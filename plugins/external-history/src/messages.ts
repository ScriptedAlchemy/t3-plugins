import de from "./messages/de.json" with { type: "json" };
import en from "./messages/en.json" with { type: "json" };
import es from "./messages/es.json" with { type: "json" };
import fr from "./messages/fr.json" with { type: "json" };
import ja from "./messages/ja.json" with { type: "json" };
import ko from "./messages/ko.json" with { type: "json" };
import pl from "./messages/pl.json" with { type: "json" };
import ptBR from "./messages/pt-BR.json" with { type: "json" };
import ru from "./messages/ru.json" with { type: "json" };
import sv from "./messages/sv.json" with { type: "json" };
import zh from "./messages/zh.json" with { type: "json" };

type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { readonly other: string };
type Catalog = {
  readonly [Key in keyof typeof en]: (typeof en)[Key] extends string ? string : Plural;
};

const catalogs = new Map<string, Catalog>(
  Object.entries({ de, en, es, fr, ja, ko, pl, "pt-BR": ptBR, ru, sv, zh }),
);

export type Say = (key: keyof Catalog, values?: Readonly<Record<string, string | number>>) => string;

/** The plugin's own text in one of T3 Code's languages, or in English. */
export const speak = (locale: string | undefined): Say => {
  const found = catalogs.get(locale ?? "en");
  const catalog = found ?? en;
  const language = found ? locale : "en";
  const plurals = new Intl.PluralRules(language);
  const numbers = new Intl.NumberFormat(language);
  return (key, values = {}) => {
    const message: string | Plural = catalog[key];
    const template =
      typeof message === "string"
        ? message
        : (message[plurals.select(Number(values["count"]))] ?? message.other);
    return template.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = values[name]!;
      return typeof value === "number" ? numbers.format(value) : value;
    });
  };
};
