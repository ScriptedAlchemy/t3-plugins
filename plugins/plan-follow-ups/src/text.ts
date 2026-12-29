/** T3 Code showed the same text while this feature was built in. */
const en = {
  ready: "Plan ready",
  implement: "Implement",
  newThread: "Implement in a new thread",
  refine: "Refine",
  sending: "Sending...",
  threadTitle: "Implement {title}",
  untitled: "Implement plan",
};

export type Text = Readonly<Record<keyof typeof en, string>>;

const translations: Readonly<Record<string, Text>> = {
  en,
  de: {
    ready: "Plan bereit",
    implement: "Umsetzen",
    newThread: "In einem neuen Thread umsetzen",
    refine: "Verfeinern",
    sending: "Wird gesendet...",
    threadTitle: "{title} umsetzen",
    untitled: "Plan umsetzen",
  },
  es: {
    ready: "Plan listo",
    implement: "Implementar",
    newThread: "Implementar en un hilo nuevo",
    refine: "Refinar",
    sending: "Enviando...",
    threadTitle: "Implementar {title}",
    untitled: "Implementar el plan",
  },
  fr: {
    ready: "Plan prêt",
    implement: "Mettre en œuvre",
    newThread: "Mettre en œuvre dans un nouveau fil",
    refine: "Affiner",
    sending: "Envoi...",
    threadTitle: "Mettre en œuvre {title}",
    untitled: "Mettre en œuvre le plan",
  },
  ja: {
    ready: "プランの準備ができました",
    implement: "実装",
    newThread: "新しいスレッドで実装",
    refine: "修正",
    sending: "送信しています...",
    threadTitle: "{title} を実装",
    untitled: "プランを実装",
  },
  ko: {
    ready: "계획 준비됨",
    implement: "구현",
    newThread: "새 스레드에서 구현",
    refine: "다듬기",
    sending: "보내는 중...",
    threadTitle: "{title} 구현",
    untitled: "계획 구현",
  },
  pl: {
    ready: "Plan gotowy",
    implement: "Zaimplementuj",
    newThread: "Zaimplementuj w nowym wątku",
    refine: "Dopracuj",
    sending: "Wysyłanie...",
    threadTitle: "Zaimplementuj: {title}",
    untitled: "Zaimplementuj plan",
  },
  "pt-BR": {
    ready: "Plano pronto",
    implement: "Implementar",
    newThread: "Implementar em uma nova thread",
    refine: "Refinar",
    sending: "Enviando...",
    threadTitle: "Implementar {title}",
    untitled: "Implementar plano",
  },
  ru: {
    ready: "План готов",
    implement: "Реализовать",
    newThread: "Реализовать в новой ветке",
    refine: "Доработать",
    sending: "Отправка...",
    threadTitle: "Реализовать: {title}",
    untitled: "Реализовать план",
  },
  sv: {
    ready: "Planen är klar",
    implement: "Genomför",
    newThread: "Genomför i en ny tråd",
    refine: "Förfina",
    sending: "Skickar...",
    threadTitle: "Genomför {title}",
    untitled: "Genomför planen",
  },
  zh: {
    ready: "计划已就绪",
    implement: "实施",
    newThread: "在新线程中实施",
    refine: "完善",
    sending: "正在发送…",
    threadTitle: "实施 {title}",
    untitled: "实施计划",
  },
};

export const textFor = (locale: string): Text => translations[locale] ?? en;

/** Puts values where the text names them, as in `{title}`. */
export const fill = (text: string, values: Readonly<Record<string, string>>) =>
  text.replace(/\{(\w+)\}/g, (name, key: string) => values[key] ?? name);
