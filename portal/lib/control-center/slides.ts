// VRX — Proof of Flows · the SLIDESHOW deck. The on-screen slide content for the self-driving narrated
// intro that leads into the live proof suite. The VOICE lines live in scripts/control-center/narration/script.mjs
// (keyed `slide-<id>`) and are pre-rendered to /control/narration/slide-<id>.mp3; the page plays the matching clip
// while each slide is shown and auto-advances when the clip ends. Keep bullets SHORT + EXACT — the voice carries
// the detail. (This TS copy is what the client page imports; the .mjs script copy is what the renderer reads —
// keep the ids + intent in sync.)

export type Slide = {
  id: string;
  title: string;
  subtitle?: string;
  bullets: string[];
};

export const SLIDES: Slide[] = [
  {
    id: "what",
    title: "VRX",
    subtitle: "a private, on-chain reservation primitive",
    bullets: [
      "One source of truth for who reserved what.",
      "For sellers of unique, non-substitutable inventory — homes, cars, land, equipment, slots.",
      "View → book → reserve → pay a deposit → hold. Privately.",
    ],
  },
  {
    id: "problem",
    title: "The problem it solves",
    bullets: [
      "A seller has inventory many sales teams want to sell — teams that don't trust each other.",
      "Who got the unit first? Was it really held? Did the deposit really land?",
      "Today that lives in spreadsheets and phone calls — and it double-sells.",
    ],
  },
  {
    id: "how",
    title: "How VRX works",
    bullets: [
      "VRX is the notary, not the bank.",
      "Every real-world identity stays an opaque hash — no names, no deal terms, ever on a public chain.",
      "The reservation, the hold, the proof — on-chain. The money and the people — private.",
    ],
  },
  {
    id: "onboard",
    title: "Going live in about a week",
    bullets: [
      "A developer brings their existing contracts and data — whatever they already have.",
      "Our AI reads them inside a secure enclave — a TEE — and builds their database to today's real state.",
      "Our local office vets it. Then they go live.",
    ],
  },
  {
    id: "proof",
    title: "So let me prove it",
    subtitle: "every flow — live, on screen",
    bullets: [
      "Buyers, developers, agents — each in their real role.",
      "Real money into escrow. Real attacks, refused. Real AI negotiation.",
      "Every step, a proof you can watch.",
    ],
  },
];
