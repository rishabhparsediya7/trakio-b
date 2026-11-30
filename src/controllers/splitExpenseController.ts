import { Request, Response } from "express"
import { body, param, validationResult } from "express-validator"
import SplitExpenseService from "../services/splitExpenseService"
import ActivityService from "../services/activityService"
import GroupChatService from "../services/groupChatService"
import { sendPushNotification } from "../firebaseAdmin"
import { getIO } from "../socket"
import {
  areGroupMembers,
  canViewSplitExpense,
  isGroupMember,
} from "../utils/access"

// Validation middleware
export const createSplitExpenseValidation = [
  body("description").notEmpty().withMessage("Description is required"),
  body("totalAmount")
    .isFloat({ min: 0.01 })
    .withMessage("Amount must be a positive number"),
  body("participants")
    .isArray({ min: 1 })
    .withMessage("At least one participant is required"),
  body("participants.*.userId")
    .isUUID()
    .withMessage("Invalid participant userId"),
  body("participants.*.amountOwed")
    .isFloat({ min: 0 })
    .withMessage("Amount owed must be non-negative"),
  body("paidBy").isUUID().withMessage("paidBy must be a valid userId"),
]

export const settleUpValidation = [
  body("splitExpenseId").isUUID().withMessage("Invalid split expense ID"),
  body("payerId").isUUID().withMessage("Invalid payer ID"),
  body("payeeId").isUUID().withMessage("Invalid payee ID"),
  body("amount").isFloat({ min: 0.01 }).withMessage("Amount must be positive"),
]

/**
 * Create a new split expense
 */
export const createSplitExpense = async (req: Request, res: Response) => {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() })
    }

    const {
      description,
      totalAmount,
      category,
      participants,
      expenseDate,
      paidBy,
      groupId,
      splitType,
    } = req.body
    const createdBy = req.userId
    const participantIds: string[] = participants.map((p: any) => p.userId)

    if (new Set(participantIds).size !== participantIds.length) {
      return res
        .status(400)
        .json({ success: false, message: "A person is listed more than once" })
    }

    // Compare in paise so decimals can't cause false mismatches.
    const toPaise = (value: unknown) => Math.round(Number(value) * 100)
    const shareTotal = participants.reduce(
      (total: number, p: any) => total + toPaise(p.amountOwed),
      0
    )
    if (shareTotal !== toPaise(totalAmount)) {
      return res
        .status(400)
        .json({ success: false, message: "Shares must add up to the total" })
    }

    // Group splits stay inside the group; other splits must involve the creator.
    const allowed = groupId
      ? await areGroupMembers(groupId, [createdBy, paidBy, ...participantIds])
      : paidBy === createdBy || participantIds.includes(createdBy)
    if (!allowed) {
      return res.status(403).json({ success: false, message: "Not allowed" })
    }

    const result = await SplitExpenseService.createSplitExpense({
      createdBy,
      description,
      totalAmount,
      category,
      participants,
      expenseDate,
      paidBy,
      groupId,
      splitType,
    })

    if (result.success) {
      const expenseId = result.data?.id || ""

      // Log activity
      const recipientUserIds = participants
        .map((p: any) => p.userId)
        .filter((id: string) => id !== createdBy)

      await ActivityService.logAndNotify(
        {
          userId: createdBy,
          targetUserId:
            recipientUserIds.length === 1 ? recipientUserIds[0] : undefined,
          groupId: groupId || undefined,
          splitExpenseId: expenseId,
          action: "expense_created",
          description: `Added ₹${totalAmount} for ${description}`,
          metadata: {
            totalAmount,
            description,
            splitType: splitType || "equal",
            category,
          },
        },
        {
          recipientUserIds,
          title: groupId ? "New Group Expense" : "New Split Expense",
          body: `You've been added to a split expense: ${description} (₹${totalAmount})`,
          data: { type: "split_expense", splitExpenseId: expenseId },
          type: "split_expense",
          excludeUserId: createdBy,
        }
      )

      // If 1:1 (non-group) expense with a friend, send a system chat message
      if (!groupId && recipientUserIds.length === 1) {
        const friendId = recipientUserIds[0]
        // We'll emit via socket if available, and save to DB via the chat system
        // For now, the controller sends the push notification above
        // The socket integration will handle real-time delivery in Phase 4
      }

      // If group expense, add a system message in group chat
      if (groupId) {
        const chatResult = await GroupChatService.addSystemMessage(
          groupId,
          paidBy, // Use the payer as the sender for better chat alignment
          "expense_added",
          `💰 Added expense: ${description} — ₹${totalAmount}`,
          {
            splitExpenseId: expenseId,
            amount: totalAmount,
            description,
            paidBy,
          }
        )

        if (chatResult.success) {
          // Emit socket message for real-time update
          try {
            getIO()
              .to(`group:${groupId}`)
              .emit("receive-group-message", chatResult.data)
          } catch (err) {
            console.error("Socket emit failed (create):", err)
          }
        }
      }

      return res.status(201).json(result)
    } else {
      return res.status(400).json(result)
    }
  } catch (error) {
    console.error("createSplitExpense error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Get all split expenses for the authenticated user
 */
export const getSplitExpenses = async (req: Request, res: Response) => {
  try {
    const userId = req.userId
    const result = await SplitExpenseService.getSplitExpenses(userId)
    return res.status(200).json(result)
  } catch (error) {
    console.error("getSplitExpenses error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Get details of a specific split expense
 */
export const getSplitExpenseDetails = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    if (!(await canViewSplitExpense(id, req.userId))) {
      return res
        .status(404)
        .json({ success: false, message: "Split expense not found" })
    }
    const result = await SplitExpenseService.getSplitExpenseDetails(id)

    if (result.success) {
      return res.status(200).json(result)
    } else {
      return res.status(404).json(result)
    }
  } catch (error) {
    console.error("getSplitExpenseDetails error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Get all balances with friends
 */
export const getUserBalances = async (req: Request, res: Response) => {
  try {
    const userId = req.userId
    const result = await SplitExpenseService.getUserBalances(userId)
    return res.status(200).json(result)
  } catch (error) {
    console.error("getUserBalances error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Get balance with a specific friend
 */
export const getBalanceWithFriend = async (req: Request, res: Response) => {
  try {
    const userId = req.userId
    const { friendId } = req.params
    const result = await SplitExpenseService.getBalanceWithFriend(
      userId,
      friendId
    )
    return res.status(200).json(result)
  } catch (error) {
    console.error("getBalanceWithFriend error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Settle up - record a payment
 */
export const settleUp = async (req: Request, res: Response) => {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() })
    }

    const { splitExpenseId, payerId, payeeId, note } = req.body
    const amount = Number(req.body.amount)

    // Only the two people in a payment may record it.
    if (req.userId !== payerId && req.userId !== payeeId) {
      return res.status(403).json({ success: false, message: "Not allowed" })
    }
    const result = await SplitExpenseService.settleUp({
      splitExpenseId,
      payerId,
      payeeId,
      amount,
      note,
    })

    if (result.success) {
      // Log activity + notify
      await ActivityService.logAndNotify(
        {
          userId: payerId,
          targetUserId: payeeId,
          splitExpenseId,
          action: "settlement_created",
          description: `Paid ₹${amount}${note ? ` for ${note}` : ""}`,
          metadata: { amount, payerId, payeeId, note },
        },
        {
          recipientUserIds: [payeeId],
          title: "Payment Received",
          body: `You received a payment of ₹${amount}${note ? `: ${note}` : ""}`,
          data: { type: "settlement", splitExpenseId, payerId },
          type: "settlement",
          excludeUserId: payerId,
        }
      )
      return res.status(200).json(result)
    } else {
      return res.status(400).json(result)
    }
  } catch (error) {
    console.error("settleUp error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Get settlement history with a friend
 */
export const getSettlementHistory = async (req: Request, res: Response) => {
  try {
    const userId = req.userId
    const { friendId } = req.params
    const result = await SplitExpenseService.getSettlementHistory(
      userId,
      friendId
    )
    return res.status(200).json(result)
  } catch (error) {
    console.error("getSettlementHistory error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Delete a split expense
 */
export const deleteSplitExpense = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const userId = req.userId

    // Get expense details before deleting for activity logging
    if (!(await canViewSplitExpense(id, userId))) {
      return res
        .status(404)
        .json({ success: false, message: "Split expense not found" })
    }
    const details = await SplitExpenseService.getSplitExpenseDetails(id)

    const result = await SplitExpenseService.deleteSplitExpense(id, userId)

    if (result.success && details.success && details.data) {
      const expense = details.data as any
      const participantIds =
        expense.participants
          ?.map((p: any) => p.userId)
          .filter((pid: string) => pid !== userId) || []

      // Log activity + notify
      await ActivityService.logAndNotify(
        {
          userId,
          groupId: expense.groupId || undefined,
          splitExpenseId: id,
          action: "expense_deleted",
          description: `Deleted expense: ${expense.description} (₹${expense.totalAmount})`,
          metadata: {
            description: expense.description,
            totalAmount: expense.totalAmount,
          },
        },
        {
          recipientUserIds: participantIds,
          title: "Expense Deleted",
          body: `An expense was deleted: ${expense.description} (₹${expense.totalAmount})`,
          data: { type: "expense_deleted", splitExpenseId: id },
          type: "expense_deleted",
          excludeUserId: userId,
        }
      )

      // If group expense, add system message
      if (expense.groupId) {
        const chatResult = await GroupChatService.addSystemMessage(
          expense.groupId,
          userId,
          "expense_deleted",
          `🗑️ Deleted expense: ${expense.description} (₹${expense.totalAmount})`,
          {
            splitExpenseId: id,
            description: expense.description,
            amount: expense.totalAmount,
          }
        )

        if (chatResult.success) {
          // Emit socket message for real-time update
          try {
            getIO()
              .to(`group:${expense.groupId}`)
              .emit("receive-group-message", chatResult.data)
          } catch (err) {
            console.error("Socket emit failed (delete):", err)
          }
        }
      }

      return res.status(200).json(result)
    } else if (result.success) {
      return res.status(200).json(result)
    } else {
      return res.status(400).json(result)
    }
  } catch (error) {
    console.error("deleteSplitExpense error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}

/**
 * Get group-scoped expenses
 */
export const getGroupExpenses = async (req: Request, res: Response) => {
  try {
    const { groupId } = req.params
    if (!(await isGroupMember(groupId, req.userId))) {
      return res.status(403).json({ success: false, message: "Not allowed" })
    }
    const result = await SplitExpenseService.getSplitExpenses(
      req.userId,
      groupId
    )
    return res.status(200).json(result)
  } catch (error) {
    console.error("getGroupExpenses error:", error)
    return res
      .status(500)
      .json({ success: false, message: "Internal server error" })
  }
}
