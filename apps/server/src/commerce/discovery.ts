const synonyms = new Map<string,string>();
for (const group of [
  "biryani biriyani biryanis biriyanis बिरयानी बिरयानीज़", "paneer panir पनीर", "chicken चिकन murgh",
  "rice chawal चावल", "prawn prawns shrimp jhinga झींगा", "egg eggs anda अंडा", "curry करी",
  "desserts dessert sweets sweet meetha mitha mithai मीठा मिठाई", "chinese चाइनीज चाइनीज़",
  "dosa dosas डोसा", "idli idly इडली", "dal daal दाल", "thali थाली", "masala मसाला",
  "spicy teekha tikha teekhi mirch मसालेदार तीखा", "veg vegetarian shakahari शाकाहारी",
  "jain जैन", "light halka हल्का", "food khana खाना meal lunch dinner breakfast नाश्ता bhojan भोजन",
  "potato potatoes aloo alu आलू", "cauliflower gobi gobhi गोभी", "spinach palak पालक",
  "chickpeas chana chhole chole छोले चना", "lentils lentil pulses", "noodles noodle chowmein नूडल्स",
  "mushroom mushrooms मशरूम", "kebab kabab kebabs kababs कबाब", "pulao pulav pilaf पुलाव",
  "tandoori तंदूरी", "butter makhan मक्खन",
  "healthy sehatmand", "fried फ्राइड", "south दक्षिण", "indian भारतीय", "north उत्तर",
]) {
  const words = group.split(" ");
  for (const word of words) synonyms.set(word, words[0]!);
}

function tokens(value: string) {
  return value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

export function normalizedFood(value: string) {
  return tokens(value).map(word => synonyms.get(word) ?? word).join(" ");
}

const filler = new Set(["a","some","something","please","mujhe","chahiye","मुझे","चाहिए","kuch","कुछ","food","dish","dishes","options","restaurant","restaurants","for","order","find","show","me","get"]);

export function mealUnitCap(saved: number | null, perDish?: number, total?: number, partySize = 1) {
  const groupTotal = Math.min(saved ?? Infinity, total ?? Infinity);
  const cap = Math.min(perDish ?? Infinity, Math.floor(groupTotal / partySize));
  return Number.isFinite(cap) ? cap : undefined;
}

export function discovery(keyword = "") {
  const raw = tokens(keyword);
  const words = raw.map(word => synonyms.get(word) ?? word).filter(word => !filler.has(word));
  const terms = words.filter(word => !["veg","jain","spicy","light"].includes(word));
  return {
    diet: words.includes("jain") ? "jain" as const : words.includes("veg") ? "veg" as const : undefined,
    matches(restaurant: { name: string; cuisine: string }, dish: { name: string; spiceLevel: number }) {
      const name = tokens(restaurant.name);
      if (raw.length && name.join(" ") === raw.join(" ")) return true;
      if (raw.length === 1 && raw[0]!.length >= 3 && !synonyms.has(raw[0]!) &&
          [...name, ...tokens(dish.name)].some(word => word.startsWith(raw[0]!))) return true;
      if (words.includes("spicy") && dish.spiceLevel < 3) return false;
      if (words.includes("light") && dish.spiceLevel > 2) return false;
      if (!terms.length) return !keyword.trim() || raw.length > 0;
      // A numbered venue must match the entire name, never a name sharing its prefix.
      if (terms.some(term => /^\d+$/.test(term))) return false;
      const venue = normalizedFood(restaurant.name).split(" ");
      const food = normalizedFood(dish.name + " " + restaurant.cuisine).split(" ");
      return terms.every(t => venue.includes(t)) || terms.every(t => food.includes(t));
    },
  };
}