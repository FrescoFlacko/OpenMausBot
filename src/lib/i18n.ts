import { productName } from "@/lib/brand";
import { en, type LocaleKey } from "@/locales";

/** The app speaks English only; callers that format dates or numbers by language read it here. */
export function activeLocale(): string {
  return "en";
}

/** English, in the region the system names (en-GB, en-IN) so dates and numbers read as the person expects. */
export function intlLocale(system: string | undefined = globalThis.navigator?.language): string {
  if (!system) return "en";
  let canonical: string | undefined;
  try {
    canonical = Intl.getCanonicalLocales(system)[0];
  } catch {
    return "en";
  }
  return canonical?.toLowerCase().split("-")[0] === "en" ? canonical : "en";
}

export function tFromServer(key: string | undefined, fallback: string, params?: Record<string, string | number>): string;
export function tFromServer(key: string | undefined, fallback: string | undefined, params?: Record<string, string | number>): string | undefined;
export function tFromServer(key: string | undefined, fallback: string | undefined, params?: Record<string, string | number>): string | undefined {
  if (!key || !Object.hasOwn(en, key)) return fallback;
  const template = en[key as LocaleKey];
  const unfilled = [...template.matchAll(/\{(\w+)\}/g)].some(([, name]) => !params || !Object.hasOwn(params, name!));
  return unfilled ? fallback : t(key as LocaleKey, params);
}

/** `{app}` is the product's name as a person reads it (productName) unless `params` names it. A key English does not
 * carry shows itself: a dynamic call site must not unmount the view it renders. */
export function t(key: LocaleKey, params?: Record<string, string | number>): string {
  const template = en[key] ?? key;
  if (!params && !template.includes("{app}")) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params && name in params ? String(params[name]) : name === "app" ? productName() : match,
  );
}
