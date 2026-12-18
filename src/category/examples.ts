/** The category names in the order the app shows them. */
export const CATEGORIES = [
  "Food & Dining",
  "Groceries",
  "Transportation",
  "Travel",
  "Shopping",
  "Rent",
  "Bills & Utilities",
  "Health",
  "Entertainment",
  "Others",
] as const

export type CategoryName = (typeof CATEGORIES)[number]

const notes = (list: string) => list.split(";").map((note) => note.trim())

/**
 * Short, typical notes for each category. The model compares a new note with
 * these, so adding a good example here teaches it without any training.
 */
export const EXAMPLES: Record<CategoryName, string[]> = {
  "Food & Dining": notes(`
    lunch; dinner at a restaurant; breakfast; coffee; tea and snacks;
    food delivery; pizza; street food; drinks at a bar; ice cream; cake;
    biryani; cafe; burger and fries; team lunch; juice; paratha and curd;
    rolls and shawarma; kebabs; lassi and milkshake; south indian meal;
    noodles; tiffin service; restaurant bill; sweets`),
  Groceries: notes(`
    groceries; vegetables and fruits; milk and bread; supermarket;
    rice, flour and lentils; monthly ration; grocery delivery;
    eggs and butter; cooking oil and spices; fruits from the market;
    bread, butter and jam; eggs; paneer and curd packets;
    household provisions; onions and potatoes; dal and rice packets`),
  Transportation: notes(`
    taxi ride; cab fare; bus ticket; fuel for the car; petrol; parking fee;
    auto rickshaw; toll; bike ride; metro card; ride to the office;
    car service; local train pass; bus pass; bike service; car repair;
    car insurance; tyre puncture; cab to the airport; auto fare; ferry;
    ev charging`),
  Travel: notes(`
    flight ticket; hotel booking; holiday trip; train ticket to another city;
    homestay; visa fee; travel package; resort stay; trek and camping trip;
    sightseeing tour; luggage; trip booking; permit for the hills; houseboat;
    temple tour; bus to another city; weekend getaway; tour guide;
    airport lounge`),
  Shopping: notes(`
    clothes; new shoes; online order; electronics; gift; household items;
    furniture; cosmetics; books; phone accessories; jewellery; bag;
    kitchen utensils; saree and kurta; shirts and trousers;
    bedsheets and curtains; plants and pots; home decor; watch; toys;
    perfume; kitchen appliance`),
  Rent: notes(`
    rent; house rent; room rent; flat deposit; monthly rent to the landlord;
    paying guest accommodation; room share; deposit for a pg;
    advance for a flat; brokerage for a new flat; hostel room rent;
    my share of the flat`),
  "Bills & Utilities": notes(`
    electricity bill; internet bill; mobile recharge; water bill;
    gas cylinder; society maintenance; insurance premium; house help salary;
    cable tv; phone bill; cook and cleaner salary; internet; newspaper;
    bank charges; credit card payment; driver salary; gas bill;
    software subscription; property tax; house cleaning`),
  Health: notes(`
    medicines; doctor visit; hospital bill; pharmacy; dentist; lab test; gym;
    medical expenses; glasses and eye test; health checkup; therapy;
    tablets and bandages; yoga class; zumba; scan and x-ray; skin clinic;
    vaccine; protein powder; consultation fee`),
  Entertainment: notes(`
    movie tickets; concert; streaming subscription; video games;
    amusement park; bowling; party; club entry; sports match tickets; museum;
    theatre show; music subscription; go karting; turf booking; gaming cafe;
    comedy show; festival pass; pool and snooker; swimming;
    cricket screening; board games; tv subscription`),
  Others: notes(`
    miscellaneous; loan repayment; donation; haircut; laundry; stationery;
    fine; repairs; payment; cash; other; courier; fees;
    money given to a friend; salon; photocopies; money lent;
    wedding gift envelope; passport photos; documents; random; tip; stuff`),
}
