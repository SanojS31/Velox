import { between, pick, rupees, seededRandom } from "./random.js";

/**
 * A made-up hardware catalogue: 12 categories of 30 products each. Every product has its own
 * short section, and the same code numbers repeat across categories (HNG-104, FST-104), which is
 * the case where dense retrieval is known to struggle.
 */

interface Category {
  prefix: string;
  name: string;
  gst: number;
  minPrice: number;
  maxPrice: number;
  /** Product types, each with the details it can come in. */
  items: [string, string[]][];
  suppliers: string[];
  intro: string;
}

const CATEGORIES: Category[] = [
  {
    prefix: "HNG",
    name: "Hinges",
    gst: 18,
    minPrice: 40,
    maxPrice: 900,
    items: [
      ["butt hinge", ["75 mm", "100 mm", "stainless steel"]],
      ["concealed cabinet hinge", ["35 mm cup", "soft-close", "full overlay"]],
      ["piano hinge", ["600 mm", "1200 mm"]],
      ["spring hinge", ["100 mm", "heavy duty"]],
      ["pivot hinge", ["heavy duty", "for glass doors"]],
    ],
    suppliers: ["Sundar Metal Works", "Nilgiri Hardware Co", "Vel Brass Industries"],
    intro:
      "Hinges for doors, cabinets and gates. Stainless steel models suit kitchens and coastal sites; zinc-plated models are for dry interiors only.",
  },
  {
    prefix: "FST",
    name: "Fasteners",
    gst: 18,
    minPrice: 3,
    maxPrice: 120,
    items: [
      ["hex bolt", ["M8 x 50", "M10 x 75", "M12 x 100"]],
      ["wood screw", ["8 x 1.5 inch", "box of 100"]],
      ["anchor bolt", ["M10 x 75", "M12 x 100", "galvanised"]],
      ["self-drilling screw", ["box of 100", "galvanised"]],
      ["carriage bolt", ["M8 x 50", "M10 x 75"]],
    ],
    suppliers: ["Arasu Fasteners", "Sundar Metal Works"],
    intro:
      "Bolts, screws and anchors. Prices are per piece unless the name says box. Galvanised items are rated for outdoor use.",
  },
  {
    prefix: "LCK",
    name: "Locks",
    gst: 18,
    minPrice: 250,
    maxPrice: 6500,
    items: [
      ["mortise lock", ["brass", "laminated body"]],
      ["padlock", ["50 mm", "70 mm", "laminated steel"]],
      ["cylinder deadbolt", ["with 3 keys", "double cylinder"]],
      ["digital door lock", ["fingerprint", "PIN and card"]],
      ["cabinet lock", ["brass", "with 2 keys"]],
    ],
    suppliers: ["Vel Brass Industries", "Nilgiri Hardware Co"],
    intro:
      "Door, cabinet and security locks. Digital locks run on four AA batteries and include a mechanical override key.",
  },
  {
    prefix: "HDL",
    name: "Handles",
    gst: 18,
    minPrice: 60,
    maxPrice: 2200,
    items: [
      ["lever handle", ["satin nickel", "matt black", "on rose"]],
      ["pull handle", ["300 mm", "matt black"]],
      ["knob set", ["antique brass", "satin nickel"]],
      ["flush handle", ["aluminium", "matt black"]],
      ["D handle", ["128 mm", "antique brass"]],
    ],
    suppliers: ["Vel Brass Industries", "Nilgiri Hardware Co", "Sundar Metal Works"],
    intro:
      "Handles and knobs for doors, drawers and wardrobes. Finishes are sold in matched sets so a room can use one finish throughout.",
  },
  {
    prefix: "BRK",
    name: "Brackets",
    gst: 18,
    minPrice: 25,
    maxPrice: 750,
    items: [
      ["shelf bracket", ["150 mm", "200 mm"]],
      ["corner brace", ["50 mm", "galvanised"]],
      ["L bracket", ["heavy duty", "powder coated"]],
      ["joist hanger", ["galvanised", "50 x 150 mm"]],
      ["wall bracket", ["pair", "heavy duty"]],
    ],
    suppliers: ["Sundar Metal Works", "Nilgiri Hardware Co"],
    intro:
      "Brackets and braces for shelves and timber frames. Each listing states the safe load per pair where it applies.",
  },
  {
    prefix: "PPF",
    name: "Pipe fittings",
    gst: 18,
    minPrice: 15,
    maxPrice: 650,
    items: [
      ["elbow", ["CPVC 1/2 inch", "CPVC 3/4 inch", "45 degree"]],
      ["tee", ["CPVC 1/2 inch", "GI 1 inch"]],
      ["reducer", ["CPVC 3/4 x 1/2 inch", "PVC 40 x 32 mm"]],
      ["union", ["GI 1 inch", "brass 1/2 inch"]],
      ["end cap", ["PVC 40 mm", "CPVC 3/4 inch"]],
    ],
    suppliers: ["Deccan Polymers", "Vel Brass Industries"],
    intro:
      "Fittings for CPVC, PVC and galvanised iron pipes. CPVC fittings are rated for hot water up to 93 degrees Celsius.",
  },
  {
    prefix: "VLV",
    name: "Valves",
    gst: 18,
    minPrice: 180,
    maxPrice: 4800,
    items: [
      ["ball valve", ["1/2 inch", "1 inch", "with lever"]],
      ["gate valve", ["1 inch", "forged brass"]],
      ["check valve", ["1/2 inch", "spring loaded"]],
      ["float valve", ["1/2 inch", "full bore"]],
      ["angle valve", ["1/2 inch", "with wall flange"]],
    ],
    suppliers: ["Vel Brass Industries", "Deccan Polymers"],
    intro:
      "Valves for domestic and light commercial plumbing. Every brass valve is pressure tested at 16 bar before dispatch.",
  },
  {
    prefix: "ADH",
    name: "Adhesives and sealants",
    gst: 18,
    minPrice: 45,
    maxPrice: 1400,
    items: [
      ["silicone sealant", ["clear", "280 ml", "weatherproof"]],
      ["epoxy adhesive", ["two-part", "fast setting"]],
      ["wood glue", ["1 kg", "fast setting"]],
      ["thread sealant tape", ["12 mm x 10 m", "pack of 10"]],
      ["PU foam", ["750 ml", "fire rated"]],
    ],
    suppliers: ["Deccan Polymers", "Malabar Tools"],
    intro:
      "Adhesives, sealants and foams. Shelf life is printed on each pack; opened sealant cartridges should be used within two weeks.",
  },
  {
    prefix: "HTL",
    name: "Hand tools",
    gst: 18,
    minPrice: 90,
    maxPrice: 3200,
    items: [
      ["claw hammer", ["450 g", "fibreglass handle"]],
      ["combination spanner set", ["8 piece", "chrome vanadium"]],
      ["screwdriver set", ["insulated", "6 piece"]],
      ["pipe wrench", ["14 inch", "18 inch"]],
      ["hacksaw", ["12 inch frame", "with 5 blades"]],
    ],
    suppliers: ["Malabar Tools", "Arasu Fasteners"],
    intro:
      "Hand tools for site and workshop use. Chrome vanadium tools carry a lifetime replacement warranty against breakage.",
  },
  {
    prefix: "PTA",
    name: "Power tool accessories",
    gst: 18,
    minPrice: 35,
    maxPrice: 2600,
    items: [
      ["masonry drill bit", ["6 mm", "8 mm", "carbide tipped"]],
      ["cutting disc", ["4 inch", "pack of 5"]],
      ["jigsaw blade", ["for wood", "HSS for metal"]],
      ["sanding sheet", ["80 grit", "120 grit"]],
      ["hole saw", ["32 mm", "bi-metal"]],
    ],
    suppliers: ["Malabar Tools", "Shakti Electricals"],
    intro:
      "Bits, blades and discs that fit standard drills, angle grinders and jigsaws. Check the arbor size before ordering discs.",
  },
  {
    prefix: "ELC",
    name: "Electrical",
    gst: 18,
    minPrice: 30,
    maxPrice: 3900,
    items: [
      ["modular switch", ["6 A", "16 A"]],
      ["MCB", ["16 A", "32 A double pole"]],
      ["extension board", ["4 socket", "with surge guard"]],
      ["LED batten", ["20 W", "IP65"]],
      ["junction box", ["IP65", "4 way"]],
    ],
    suppliers: ["Shakti Electricals"],
    intro:
      "Switches, breakers and fittings. MCBs are ISI marked; installation must be done by a licensed electrician.",
  },
  {
    prefix: "SFT",
    name: "Safety",
    gst: 12,
    minPrice: 40,
    maxPrice: 2900,
    items: [
      ["safety helmet", ["ISI marked", "with chin strap"]],
      ["cut-resistant gloves", ["level 5", "size 9"]],
      ["safety goggles", ["anti-fog", "clear lens"]],
      ["ear muffs", ["30 dB", "foldable"]],
      ["safety shoes", ["size 9", "steel toe"]],
    ],
    suppliers: ["Ganga Safety Products"],
    intro:
      "Personal protective equipment. Safety items carry 12 percent GST rather than the 18 percent on most other categories.",
  },
];

const WAREHOUSES = ["Hosur", "Coimbatore", "Pune", "Bhiwandi"];

export interface CatalogueProduct {
  code: string;
  category: string;
  name: string;
  price: number;
  unitsSold: number;
  stock: number;
  reorderLevel: number;
  supplier: string;
  warehouse: string;
  leadTimeDays: number;
  /** Set when the product is discontinued: the code that replaces it. */
  replacedBy?: string;
}

function roundPrice(value: number): number {
  if (value < 100) return value;
  return Math.round(value / 5) * 5;
}

/** Product lines added in the second print run. They make the catalogue long and repetitive. */
const SERIES = [
  "Pro series",
  "Value pack",
  "Grade A",
  "Export quality",
  "Site pack",
  "Trade series",
];

function makeProduct(
  random: () => number,
  category: Category,
  n: number,
  names: Set<string>,
  withSeries: boolean,
): CatalogueProduct {
  let name = "";
  do {
    const [noun, details] = pick(random, category.items);
    const detail = pick(random, details);
    name = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}, ${detail}`;
    if (withSeries) name += `, ${pick(random, SERIES)}`;
  } while (names.has(name));
  names.add(name);

  const reorderLevel = between(random, 2, 12) * 10;
  return {
    code: `${category.prefix}-${n}`,
    category: category.name,
    name,
    price: roundPrice(between(random, category.minPrice, category.maxPrice)),
    unitsSold: between(random, 12, 2400),
    stock: between(random, 0, 400),
    reorderLevel,
    supplier: pick(random, category.suppliers),
    warehouse: pick(random, WAREHOUSES),
    leadTimeDays: between(random, 3, 30),
  };
}

/** Marks one product of a group as discontinued, replaced by another of the same group. */
function discontinueOne(random: () => number, group: CatalogueProduct[]): void {
  const old = group[between(random, 0, group.length - 1)] as CatalogueProduct;
  let replacement = old;
  while (replacement === old) replacement = pick(random, group);
  old.replacedBy = replacement.code;
  old.stock = 0;
}

/** Codes from 101 to 130, then 20 more lines per category from 131 to 199. */
export function catalogueProducts(): CatalogueProduct[] {
  const random = seededRandom(20261224);
  const products: CatalogueProduct[] = [];
  const namesByCategory = new Map<string, Set<string>>();

  // The first run. Its random sequence must not change, or every product (and question) changes.
  for (const category of CATEGORIES) {
    // Numbers come from one shared pool, so the same number appears in several categories.
    const numbers = new Set<number>();
    while (numbers.size < 10) numbers.add(between(random, 101, 130));
    const names = new Set<string>();
    namesByCategory.set(category.name, names);
    const group = [...numbers]
      .sort((a, b) => a - b)
      .map((n) => makeProduct(random, category, n, names, false));
    discontinueOne(random, group);
    products.push(...group);
  }

  // The second run uses its own random sequence, so adding it left the first run untouched.
  const more = seededRandom(20261225);
  for (const category of CATEGORIES) {
    const numbers = new Set<number>();
    while (numbers.size < 20) numbers.add(between(more, 131, 199));
    const names = namesByCategory.get(category.name) as Set<string>;
    const group = [...numbers]
      .sort((a, b) => a - b)
      .map((n) => makeProduct(more, category, n, names, true));
    discontinueOne(more, group);
    products.push(...group);
  }

  const number = (code: string) => Number(code.slice(4));
  return products.sort(
    (a, b) =>
      CATEGORIES.findIndex((c) => c.name === a.category) -
        CATEGORIES.findIndex((c) => c.name === b.category) || number(a.code) - number(b.code),
  );
}

function productSection(p: CatalogueProduct): string {
  const facts = [
    `Unit price: ${rupees(p.price)}.`,
    `Units sold in FY 2025-26: ${p.unitsSold.toLocaleString("en-IN")}.`,
    p.replacedBy
      ? `Status: discontinued, replaced by ${p.replacedBy}. Remaining orders are served from the replacement.`
      : `Stock on hand: ${p.stock} units (reorder level ${p.reorderLevel}).`,
    `Supplier: ${p.supplier}.`,
    `Warehouse: ${p.warehouse}.`,
    `Lead time: ${p.leadTimeDays} days.`,
  ];
  return `### ${p.code} ${p.name}\n\n${facts.join(" ")}`;
}

const FRONT_MATTER = `# Kaveri Tools and Fittings: Product Catalogue FY 2025-26

## About this catalogue

This catalogue lists every product that Kaveri Tools and Fittings Pvt Ltd stocks for trade customers in the financial year 2025-26. Each product has a code made of a three-letter category prefix and a number, for example HNG-104 for a hinge. The same number can appear in more than one category, so always quote the full code with its prefix when ordering.

Prices are in Indian rupees, per piece unless the product name says otherwise, and exclude GST. Stock figures were taken on 31 March 2026 and change daily; the trade portal shows live stock.

## Ordering and delivery

Orders placed on the trade portal before 2 pm on a working day are dispatched the same day from the warehouse that holds the stock. Orders above Rs 25,000 are delivered free within Tamil Nadu, Karnataka and Maharashtra. Smaller orders and deliveries to other states pay a flat freight charge of Rs 450 per consignment.

When a product is out of stock, the lead time is the number of days the supplier needs to restock it. The portal offers a backorder at the current price, which is held for 45 days.

## Trade discounts

Trade discounts depend on the value of a single order before GST:

- Orders from Rs 25,000 to Rs 99,999 get 5 percent off.
- Orders from Rs 1,00,000 to Rs 4,99,999 get 8 percent off.
- Orders of Rs 5,00,000 and above get 12 percent off, and a dedicated account manager.

Discounts do not apply to discontinued products, and they cannot be combined with seasonal offers.

## Returns and warranty

Unused products in their original packing can be returned within 30 days of delivery for a full credit note. Cut, opened or custom-ordered items cannot be returned. Faulty products are replaced free of charge within the warranty period printed on the pack; the customer must keep the invoice number.

A restocking fee of 10 percent applies to returns worth more than Rs 50,000 in a single request.`;

export function buildCatalogue(): string {
  const products = catalogueProducts();
  const sections: string[] = [FRONT_MATTER];
  for (const category of CATEGORIES) {
    sections.push(
      `## ${category.name} (${category.prefix})\n\n${category.intro} GST on this category: ${category.gst} percent.`,
    );
    for (const p of products.filter((x) => x.category === category.name)) {
      sections.push(productSection(p));
    }
  }
  return `${sections.join("\n\n")}\n`;
}
