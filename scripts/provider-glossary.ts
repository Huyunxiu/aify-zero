import ts from "typescript";

const STATE_TYPE = "ThemeProviderState";
const SETTER = /^set[A-Z]/u;
const TERM = /^\*\*([^*]+)\*\*:\s*$/u;

/** The property names of the ThemeProviderState type, in source order. */
export function providerStateKeys(source: string): string[] {
  const file = ts.createSourceFile(
    "theme-provider.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const keys: string[] = [];
  let found = false;

  const visit = (node: ts.Node): void => {
    if (
      (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
      node.name.text === STATE_TYPE
    ) {
      found = true;
      const members = ts.isInterfaceDeclaration(node)
        ? node.members
        : ts.isTypeLiteralNode(node.type)
          ? node.type.members
          : undefined;

      if (members === undefined) {
        throw new Error(`${STATE_TYPE} must be a type literal or an interface`);
      }

      for (const member of members) {
        if (!ts.isPropertySignature(member)) {
          continue;
        }
        if (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) {
          keys.push(member.name.text);
          continue;
        }
        throw new Error(`${STATE_TYPE} has a member whose name is not a word`);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(file);

  if (!found) {
    throw new Error(`${STATE_TYPE} was not found`);
  }

  return keys;
}

/** New ThemeProviderState keys that are settings, not setters. */
export function newProviderSettingKeys(
  baseSource: string | undefined,
  currentSource: string
): string[] {
  const base = new Set(
    baseSource === undefined ? [] : providerStateKeys(baseSource)
  );

  return providerStateKeys(currentSource).filter(
    (key) => !base.has(key) && !SETTER.test(key)
  );
}

/** The bold term headings in a GLOSSARY.md file. */
export function glossaryTerms(glossary: string): string[] {
  return glossary
    .split("\n")
    .map((line) => TERM.exec(line)?.[1]?.trim())
    .filter((term): term is string => term !== undefined && term.length > 0);
}

const singular = (word: string): string =>
  word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
    ? word.slice(0, -1)
    : word;

/** The words of a setting or a term, with simple plural forms merged. */
function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[^A-Za-z0-9]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .map((word) => singular(word.toLowerCase()));
}

/** The settings that have no glossary term whose words all occur in the setting. */
export function missingGlossaryTerms(
  settings: readonly string[],
  terms: readonly string[]
): string[] {
  const glossary = terms
    .map((term) => words(term))
    .filter((termWords) => termWords.length > 0);

  return settings.filter((setting) => {
    const settingWords = words(setting);
    return !glossary.some((termWords) =>
      termWords.every((word) => settingWords.includes(word))
    );
  });
}

/** The title case name to suggest for a setting. */
export function suggestedTerm(setting: string): string {
  return setting
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[^A-Za-z0-9]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ");
}
