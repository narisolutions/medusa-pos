import type { SupportedLocale } from "@/i18n";

export type Note = { title: string; text: string };
type Translations = Partial<Record<Exclude<SupportedLocale, "en">, Note[]>>;
export type WhatsNew = Record<string, { en: Note[] } & Translations>;

/**
 * The "What's new" window, for cashiers. Before tagging a release, add its version at the top, in
 * English: every language shows it. No notes: add nothing. To translate a release, add the language
 * beside `en` (e.g. `ka: [...]`) with the same notes. Preview: APP_VERSION=0.11.0 yarn tauri dev
 */
const whatsNew: WhatsNew = {
  "0.11.0": {
    en: [
      {
        title: "Orders by date",
        text: "Orders has a new filter, Period: Today, Last 3 days or Last 7 days.",
      },
      {
        title: "Quicker typing of amounts",
        text: "When an amount is already filled in, the first key replaces it. You no longer need to clear it first. This works at checkout, in Record payment and in Refund.",
      },
      {
        title: "Correct totals after refunds",
        text: "Even after several refunds, the order page and a reprinted receipt show what the order was sold for. The Orders list shows what is left after refunds.",
      },
      {
        title: "Correct delivery time",
        text: "Activity on the order page shows when the order was really handed over. A later refund or payment no longer changes that time.",
      },
      {
        title: "Safer payments and refunds on a bad connection",
        text: "If the server doesn't answer, the till tells you. Tap again: the till first checks whether the payment or refund already went through, and only then continues.",
      },
      {
        title: "A warning before switching servers",
        text: "If changing the store or server would delete this till's register data or cart, the till asks first. Cancel keeps everything.",
      },
      {
        title: "The What's new button",
        text: "After an update, see here what has changed. A dot means there is news you haven't opened yet.",
      },
    ],
  },
};

export default whatsNew;
