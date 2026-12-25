export type Note = { title: string; text: string };
export type WhatsNew = Record<string, { en: Note[]; ka: Note[] }>;

/**
 * The "What's new" window, for cashiers. Before tagging a release, add its version at the top, with
 * the same notes in both languages; other languages show the English. No notes: add nothing.
 * Preview: APP_VERSION=0.11.0 yarn tauri dev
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
    ka: [
      {
        title: "შეკვეთები თარიღის მიხედვით",
        text: "შეკვეთებში ახალი ფილტრია, „პერიოდი“: დღეს, ბოლო 3 დღე ან ბოლო 7 დღე.",
      },
      {
        title: "თანხის უფრო სწრაფი აკრეფა",
        text: "თუ თანხა უკვე შევსებულია, პირველივე ციფრი მას ჩაანაცვლებს. წაშლა აღარ არის საჭირო. ასე მუშაობს გადახდისას, გადახდის დაფიქსირებისას და თანხის დაბრუნებისას.",
      },
      {
        title: "სწორი ჯამი თანხის დაბრუნების შემდეგ",
        text: "რამდენიმე დაბრუნების შემდეგაც შეკვეთის გვერდზე და ხელახლა დაბეჭდილ ქვითარზე ჩანს თანხა, რომლითაც შეკვეთა გაიყიდა. შეკვეთების სიაში ჩანს დაბრუნების შემდეგ დარჩენილი თანხა.",
      },
      {
        title: "მიტანის სწორი დრო",
        text: "შეკვეთის გვერდზე, „აქტივობაში“, ჩანს, როდის გაიცა შეკვეთა სინამდვილეში. შემდგომი დაბრუნება ან გადახდა ამ დროს აღარ ცვლის.",
      },
      {
        title: "უფრო საიმედო გადახდა და დაბრუნება ცუდი კავშირის დროს",
        text: "თუ სერვერმა არ უპასუხა, სალარო ამას შეგატყობინებთ. დააჭირეთ ხელახლა: სალარო ჯერ შეამოწმებს, უკვე შესრულდა თუ არა გადახდა ან დაბრუნება, და მხოლოდ ამის შემდეგ გააგრძელებს.",
      },
      {
        title: "გაფრთხილება სერვერის შეცვლამდე",
        text: "თუ ობიექტის ან სერვერის შეცვლა ამ სალაროს მონაცემებს ან კალათას წაშლის, სალარო ჯერ გკითხავთ. „გაუქმება“ ყველაფერს უცვლელად ტოვებს.",
      },
      {
        title: "ღილაკი „სიახლეები“",
        text: "განახლების შემდეგ აქ ნახავთ, რა შეიცვალა. წერტილი ნიშნავს, რომ არის სიახლეები, რომლებიც ჯერ არ გაგიხსნიათ.",
      },
    ],
  },
};

export default whatsNew;
