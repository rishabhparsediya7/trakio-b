import { CategoryName } from "./examples"

/**
 * Words that mean one category almost every time: Indian brands and Hinglish,
 * which the model doesn't know, and a few plain words. Leave out anything that
 * could go two ways ("bill", "ticket", "online"); the model sees the whole note.
 */
const WORDS: Partial<Record<CategoryName, string>> = {
  "Food & Dining": `zomato, swiggy, eatsure, dominos, domino's, pizza hut, kfc,
    mcdonalds, mcdonald's, mcd, burger king, subway, starbucks, chaayos, third wave,
    blue tokai, cafe coffee day, ccd, haldiram, haldirams, bikanervala, barbeque nation,
    theobroma, box8, faasos, behrouz, wow momo, naturals, baskin robbins,
    lunch, dinner, breakfast, brunch, khana, nashta, chai, samosa, vada pav,
    pani puri, biryani, dosa, thali, momos, maggi, dhaba, mithai`,
  Groceries: `blinkit, zepto, instamart, swiggy instamart, bigbasket, big basket,
    bbnow, dmart, d mart, jiomart, reliance fresh, reliance smart, spencers, natures basket,
    country delight, milkbasket, licious, grocery, groceries, kirana, ration, rashan,
    sabzi, sabji, doodh, atta, vegetables, supermarket`,
  Transportation: `uber, ola, rapido, namma yatri, blusmart, yulu, bounce, quick ride,
    fastag, petrol, diesel, cng, fuel, toll, parking, auto rickshaw, rickshaw,
    metro card, cab, taxi, petrol pump, hp pump, indian oil, bharat petroleum`,
  Travel: `irctc, makemytrip, goibibo, cleartrip, ixigo, yatra, easemytrip, redbus,
    abhibus, oyo, airbnb, booking.com, agoda, trivago, indigo, vistara, air india, akasa,
    spicejet, flight, flights, hotel, hostel, homestay, resort, visa`,
  Shopping: `amazon, flipkart, myntra, ajio, meesho, nykaa, tata cliq, snapdeal,
    decathlon, ikea, croma, reliance digital, vijay sales, lenskart, zara, h&m, westside,
    zudio, pantaloons, lifestyle store, shoppers stop, max fashion, uniqlo, tanishq,
    caratlane, pepperfry, boat earphones, kapde, joote, clothes, shoes`,
  Rent: `rent, kiraya, kiraaya, kiraya ghar, pg rent, house rent, flat rent, room rent,
    nobroker, landlord`,
  "Bills & Utilities": `airtel, jio, vodafone, bsnl, act fibernet, hathway, tata play,
    dish tv, d2h, bescom, bses, mahadiscom, msedcl, tata power, adani electricity, torrent power,
    tneb, indane, bharat gas, hp gas, lic, electricity, bijli, wifi, wi-fi, broadband,
    recharge, postpaid, cylinder, maid, society maintenance, water can`,
  Health: `apollo pharmacy, apollo hospital, pharmeasy, netmeds, 1mg, tata 1mg, medplus,
    practo, cult fit, cult.fit, cultfit, golds gym, dawai, dawa, davai, medicine, medicines,
    doctor, dentist, hospital, pharmacy, chemist, blood test, physiotherapy`,
  Entertainment: `netflix, prime video, amazon prime, hotstar, jiohotstar, sonyliv, sony liv,
    zee5, spotify, gaana, jiosaavn, youtube premium, bookmyshow, book my show, pvr, inox,
    cinepolis, imagicaa, wonderla, timezone, smaaash, playstation, xbox, movie, movies,
    concert, bowling`,
  Others: `urban company, dunzo, porter, challan, donation`,
}

// A note can contain a word and still be about something else.
const PHRASES: Partial<Record<CategoryName, string>> = {
  Transportation: `rickshaw ka kiraya, auto ka kiraya, cab ka kiraya, car wash`,
  Travel: `car rent, bike rent, scooter rent, scooty rent, rent a car, rent a bike, car rental,
    bike rental, scooter rental`,
  Groceries: `chai patti`,
}

/** Lower case, no accents, digits kept ("1mg"), punctuation turned to spaces. */
const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

const entries: { words: string; category: CategoryName }[] = [WORDS, PHRASES]
  .flatMap((group) => Object.entries(group))
  .flatMap(([category, list]) =>
    list.split(",").map((words) => ({
      words: plain(words),
      category: category as CategoryName,
    }))
  )
  // Longest first, so "amazon prime" is read before "amazon".
  .sort((a, b) => b.words.length - a.words.length)

/** The category a note's own words give away, or null if none or several do. */
export const matchKeywords = (note: string): CategoryName | null => {
  let text = ` ${plain(note)} `
  const found = new Set<CategoryName>()
  for (const { words, category } of entries) {
    const at = ` ${words} `
    if (!text.includes(at)) continue
    found.add(category)
    text = text.split(at).join(" | ")
  }
  return found.size === 1 ? [...found][0] : null
}
