import { collectNamespaces, elementTextRaw, type XmlElement } from './xml.ts';

export const OMML_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

const ESCAPE_CHARS = new Set(['{', '}', '_', '^', '#', '&', '$', '%', '~']);
const BACKSLASH = '\\';
const BRK = '\\\\';
const ALN = '&';
const FUNC_PLACE = '{fe}';

const CHR: Readonly<Record<string, string>> = {
  // Top accents
  '\u0300': '\\grave{',
  '\u0301': '\\acute{',
  '\u0302': '\\hat{',
  '\u0303': '\\tilde{',
  '\u0304': '\\bar{',
  '\u0305': '\\overbar{',
  '\u0306': '\\breve{',
  '\u0307': '\\dot{',
  '\u0308': '\\ddot{',
  '\u0309': '\\ovhook{',
  '\u030a': '\\ocirc{',
  '\u030c': '\\check{',
  '\u0310': '\\candra{',
  '\u0312': '\\oturnedcomma{',
  '\u0315': '\\ocommatopright{',
  '\u031a': '\\droang{',
  '\u0338': '\\not{',
  '\u20d0': '\\leftharpoonaccent{',
  '\u20d1': '\\rightharpoonaccent{',
  '\u20d2': '\\vertoverlay{',
  '\u20d6': '\\overleftarrow{',
  '\u20d7': '\\vec{',
  '\u20db': '\\dddot{',
  '\u20dc': '\\ddddot{',
  '\u20e1': '\\overleftrightarrow{',
  '\u20e7': '\\annuity{',
  '\u20e9': '\\widebridgeabove{',
  '\u20f0': '\\asteraccent{',
  // Bottom accents
  '\u0330': '\\wideutilde{',
  '\u0331': '\\underbar{',
  '\u20e8': '\\threeunderdot{',
  '\u20ec': '\\underrightharpoondown{',
  '\u20ed': '\\underleftharpoondown{',
  '\u20ee': '\\underleftarrow{',
  '\u20ef': '\\underrightarrow{',
  // Over | group
  '\u23b4': '\\overbracket{',
  '\u23dc': '\\overparen{',
  '\u23de': '\\overbrace{',
  // Under | group
  '\u23b5': '\\underbracket{',
  '\u23dd': '\\underparen{',
  '\u23df': '\\underbrace{',
};

const CHR_BO: Readonly<Record<string, string>> = {
  '\u2140': '\\Bbbsum',
  '\u220f': '\\prod',
  '\u2210': '\\coprod',
  '\u2211': '\\sum',
  '\u222b': '\\int',
  '\u22c0': '\\bigwedge',
  '\u22c1': '\\bigvee',
  '\u22c2': '\\bigcap',
  '\u22c3': '\\bigcup',
  '\u2a00': '\\bigodot',
  '\u2a01': '\\bigoplus',
  '\u2a02': '\\bigotimes',
};

const T_SYMBOLS: Readonly<Record<string, string>> = {
  // Greek letters (mathematical italic)
  '\u{1d6fc}': '\\alpha ',
  '\u{1d6fd}': '\\beta ',
  '\u{1d6fe}': '\\gamma ',
  '\u{1d6ff}': '\\delta ',
  '\u{1d700}': '\\epsilon ',
  '\u{1d701}': '\\zeta ',
  '\u{1d702}': '\\eta ',
  '\u{1d703}': '\\theta ',
  '\u{1d704}': '\\iota ',
  '\u{1d705}': '\\kappa ',
  '\u{1d706}': '\\lambda ',
  '\u{1d707}': '\\mu ',
  '\u{1d708}': '\\nu ',
  '\u{1d709}': '\\xi ',
  '\u{1d70a}': '\\omicron ',
  '\u{1d70b}': '\\pi ',
  '\u{1d70c}': '\\rho ',
  '\u{1d70d}': '\\varsigma ',
  '\u{1d70e}': '\\sigma ',
  '\u{1d70f}': '\\tau ',
  '\u{1d710}': '\\upsilon ',
  '\u{1d711}': '\\phi ',
  '\u{1d712}': '\\chi ',
  '\u{1d713}': '\\psi ',
  '\u{1d714}': '\\omega ',
  '\u{1d715}': '\\partial ',
  '\u{1d716}': '\\varepsilon ',
  '\u{1d717}': '\\vartheta ',
  '\u{1d718}': '\\varkappa ',
  '\u{1d719}': '\\varphi ',
  '\u{1d71a}': '\\varrho ',
  '\u{1d71b}': '\\varpi ',
  // Relation symbols
  '\u2190': '\\leftarrow ',
  '\u2191': '\\uparrow ',
  '\u2192': '\\rightarrow ',
  '\u2193': '\\downarrow ',
  '\u2194': '\\leftrightarrow ',
  '\u2195': '\\updownarrow ',
  '\u2196': '\\nwarrow ',
  '\u2197': '\\nearrow ',
  '\u2198': '\\searrow ',
  '\u2199': '\\swarrow ',
  '\u22ee': '\\vdots ',
  '\u22ef': '\\cdots ',
  '\u22f0': '\\adots ',
  '\u22f1': '\\ddots ',
  '\u2260': '\\ne ',
  '\u2264': '\\leq ',
  '\u2265': '\\geq ',
  '\u2266': '\\leqq ',
  '\u2267': '\\geqq ',
  '\u2268': '\\lneqq ',
  '\u2269': '\\gneqq ',
  '\u226a': '\\ll ',
  '\u226b': '\\gg ',
  '\u2208': '\\in ',
  '\u2209': '\\notin ',
  '\u220b': '\\ni ',
  '\u220c': '\\nni ',
  // Ordinary symbols
  '\u221e': '\\infty ',
  // Binary relations
  '\u00b1': '\\pm ',
  '\u2213': '\\mp ',
  // Italic, Latin, uppercase
  '\u{1d434}': 'A',
  '\u{1d435}': 'B',
  '\u{1d436}': 'C',
  '\u{1d437}': 'D',
  '\u{1d438}': 'E',
  '\u{1d439}': 'F',
  '\u{1d43a}': 'G',
  '\u{1d43b}': 'H',
  '\u{1d43c}': 'I',
  '\u{1d43d}': 'J',
  '\u{1d43e}': 'K',
  '\u{1d43f}': 'L',
  '\u{1d440}': 'M',
  '\u{1d441}': 'N',
  '\u{1d442}': 'O',
  '\u{1d443}': 'P',
  '\u{1d444}': 'Q',
  '\u{1d445}': 'R',
  '\u{1d446}': 'S',
  '\u{1d447}': 'T',
  '\u{1d448}': 'U',
  '\u{1d449}': 'V',
  '\u{1d44a}': 'W',
  '\u{1d44b}': 'X',
  '\u{1d44c}': 'Y',
  '\u{1d44d}': 'Z',
  // Italic, Latin, lowercase
  '\u{1d44e}': 'a',
  '\u{1d44f}': 'b',
  '\u{1d450}': 'c',
  '\u{1d451}': 'd',
  '\u{1d452}': 'e',
  '\u{1d453}': 'f',
  '\u{1d454}': 'g',
  '\u210e': 'h',
  '\u{1d456}': 'i',
  '\u{1d457}': 'j',
  '\u{1d458}': 'k',
  '\u{1d459}': 'l',
  '\u{1d45a}': 'm',
  '\u{1d45b}': 'n',
  '\u{1d45c}': 'o',
  '\u{1d45d}': 'p',
  '\u{1d45e}': 'q',
  '\u{1d45f}': 'r',
  '\u{1d460}': 's',
  '\u{1d461}': 't',
  '\u{1d462}': 'u',
  '\u{1d463}': 'v',
  '\u{1d464}': 'w',
  '\u{1d465}': 'x',
  '\u{1d466}': 'y',
  '\u{1d467}': 'z',
};

const FUNC_TEMPLATES: Readonly<Record<string, string>> = {
  sin: '\\sin({fe})',
  cos: '\\cos({fe})',
  tan: '\\tan({fe})',
  arcsin: '\\arcsin({fe})',
  arccos: '\\arccos({fe})',
  arctan: '\\arctan({fe})',
  arccot: '\\operatorname{arccot}({fe})',
  sinh: '\\sinh({fe})',
  cosh: '\\cosh({fe})',
  tanh: '\\tanh({fe})',
  coth: '\\coth({fe})',
  sec: '\\sec({fe})',
  csc: '\\csc({fe})',
  log: '\\log({fe})',
  ln: '\\ln({fe})',
  exp: '\\exp({fe})',
  det: '\\det({fe})',
  gcd: '\\gcd({fe})',
  lcm: '\\operatorname{lcm}({fe})',
  lim: '\\lim({fe})',
  max: '\\max({fe})',
  min: '\\min({fe})',
  sup: '\\sup({fe})',
  inf: '\\inf({fe})',
  dim: '\\dim({fe})',
  ker: '\\ker({fe})',
  hom: '\\hom({fe})',
  deg: '\\deg({fe})',
  arg: '\\arg({fe})',
};

const LIM_FUNC_PREFIX: Readonly<Record<string, string>> = {
  lim: '\\lim',
  max: '\\max',
  min: '\\min',
};

const DIRECT_TAGS = new Set(['box', 'sSub', 'sSup', 'sSubSup', 'num', 'den', 'deg', 'e']);
const PR_VAL_TAGS = new Set(['chr', 'pos', 'begChr', 'endChr', 'sepChr', 'type']);

type OmmlPr = {
  readonly text: string;
  readonly chr?: string;
  readonly pos?: string;
  readonly begChr?: string;
  readonly endChr?: string;
  readonly sepChr?: string;
  readonly type?: string;
};

const EMPTY_PR: OmmlPr = { text: '' };

const exactLocalName = (tag: string): string => {
  const colonIdx = tag.indexOf(':');
  return colonIdx === -1 ? tag : tag.slice(colonIdx + 1);
};

const tagPrefix = (tag: string): string => {
  const colonIdx = tag.indexOf(':');
  return colonIdx === -1 ? '' : tag.slice(0, colonIdx);
};

/** Check whether an XML element belongs to the OMML math namespace. */
export const isOmmlElement = (element: XmlElement, namespaces: ReadonlyMap<string, string>): boolean => {
  const elNamespaces = collectNamespaces(element, namespaces);
  const prefix = tagPrefix(element.tag);
  const resolved = elNamespaces.get(prefix);
  if (resolved !== undefined) {
    return resolved === OMML_NAMESPACE;
  }
  return prefix === 'm';
};

const getOmmlValAttr = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string | undefined => {
  const elNamespaces = collectNamespaces(element, namespaces);
  for (const [key, value] of element.attrs) {
    const colonIdx = key.indexOf(':');
    if (colonIdx === -1) {
      if (key === 'val') return value;
      continue;
    }
    const local = key.slice(colonIdx + 1);
    if (local !== 'val') continue;
    const prefix = key.slice(0, colonIdx);
    const resolved = elNamespaces.get(prefix);
    if (resolved === OMML_NAMESPACE || (resolved === undefined && prefix === 'm')) {
      return value;
    }
  }
  return undefined;
};

const escapeLatex = (input: string): string => {
  const normalized = input.replaceAll('\\\\', '\\');
  let last = '';
  let out = '';
  for (const ch of normalized) {
    if (ESCAPE_CHARS.has(ch) && last !== BACKSLASH) {
      out += BACKSLASH + ch;
    } else {
      out += ch;
    }
    last = ch;
  }
  return out;
};

const parsePr = (element: XmlElement, namespaces: ReadonlyMap<string, string>): OmmlPr => {
  const elNamespaces = collectNamespaces(element, namespaces);
  let text = '';
  let chr: string | undefined;
  let pos: string | undefined;
  let begChr: string | undefined;
  let endChr: string | undefined;
  let sepChr: string | undefined;
  let type: string | undefined;

  for (const child of element.children) {
    if (child.kind !== 'element') continue;
    if (!isOmmlElement(child.element, elNamespaces)) continue;
    const stag = exactLocalName(child.element.tag);
    if (stag === 'brk') {
      text += BRK;
    } else if (PR_VAL_TAGS.has(stag)) {
      const val = getOmmlValAttr(child.element, elNamespaces);
      if (val !== undefined) {
        if (stag === 'chr') chr = val;
        else if (stag === 'pos') pos = val;
        else if (stag === 'begChr') begChr = val;
        else if (stag === 'endChr') endChr = val;
        else if (stag === 'sepChr') sepChr = val;
        else if (stag === 'type') type = val;
      }
    }
  }

  return {
    text,
    ...(chr !== undefined ? { chr } : {}),
    ...(pos !== undefined ? { pos } : {}),
    ...(begChr !== undefined ? { begChr } : {}),
    ...(endChr !== undefined ? { endChr } : {}),
    ...(sepChr !== undefined ? { sepChr } : {}),
    ...(type !== undefined ? { type } : {}),
  };
};

type ChildEntry =
  | { readonly stag: string; readonly kind: 'pr'; readonly pr: OmmlPr }
  | { readonly stag: string; readonly kind: 'text'; readonly text: string };

const processChildrenList = (
  element: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  include?: ReadonlySet<string>,
): ChildEntry[] => {
  const elNamespaces = collectNamespaces(element, namespaces);
  const results: ChildEntry[] = [];

  for (const child of element.children) {
    if (child.kind !== 'element') continue;
    if (!isOmmlElement(child.element, elNamespaces)) continue;
    const stag = exactLocalName(child.element.tag);
    if (include !== undefined && !include.has(stag)) continue;

    if (stag.endsWith('Pr')) {
      results.push({ stag, kind: 'pr', pr: parsePr(child.element, elNamespaces) });
      continue;
    }

    const rendered = renderOmmlTag(child.element, stag, elNamespaces);
    if (rendered !== undefined) {
      results.push({ stag, kind: 'text', text: rendered });
    }
  }

  return results;
};

const processChildrenText = (
  element: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  include?: ReadonlySet<string>,
): string => {
  let out = '';
  for (const entry of processChildrenList(element, namespaces, include)) {
    out += entry.kind === 'pr' ? entry.pr.text : entry.text;
  }
  return out;
};

const processChildrenMap = (
  element: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  include?: ReadonlySet<string>,
): { readonly texts: Map<string, string>; readonly prs: Map<string, OmmlPr> } => {
  const texts = new Map<string, string>();
  const prs = new Map<string, OmmlPr>();
  for (const entry of processChildrenList(element, namespaces, include)) {
    if (entry.kind === 'pr') {
      prs.set(entry.stag, entry.pr);
    } else {
      texts.set(entry.stag, entry.text);
    }
  }
  return { texts, prs };
};

const renderAcc = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts, prs } = processChildrenMap(element, namespaces);
  const pr = prs.get('accPr') ?? EMPTY_PR;
  const prefix = (pr.chr !== undefined ? CHR[pr.chr] : undefined) ?? '\\hat{';
  return `${prefix}${texts.get('e') ?? ''}}`;
};

const renderBar = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts, prs } = processChildrenMap(element, namespaces);
  const pr = prs.get('barPr') ?? EMPTY_PR;
  const prefix = pr.pos === 'bot' ? '\\underline{' : '\\overline{';
  return `${pr.text}${prefix}${texts.get('e') ?? ''}}`;
};

const renderD = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const entries = processChildrenList(element, namespaces);
  let pr: OmmlPr = EMPTY_PR;
  const parts: string[] = [];
  for (const entry of entries) {
    if (entry.kind === 'pr' && entry.stag === 'dPr') {
      pr = entry.pr;
    } else if (entry.kind === 'text' && entry.stag === 'e') {
      parts.push(entry.text);
    }
  }
  const rawLeft = pr.begChr === undefined ? '(' : (T_SYMBOLS[pr.begChr] ?? pr.begChr);
  const rawRight = pr.endChr === undefined ? ')' : (T_SYMBOLS[pr.endChr] ?? pr.endChr);
  const left = rawLeft === '' ? '.' : escapeLatex(rawLeft);
  const right = rawRight === '' ? '.' : escapeLatex(rawRight);
  const sep = pr.sepChr ?? ',';
  return `${pr.text}\\left${left}${parts.join(sep)}\\right${right}`;
};

const renderF = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts, prs } = processChildrenMap(element, namespaces);
  const pr = prs.get('fPr') ?? EMPTY_PR;
  const num = texts.get('num') ?? '';
  const den = texts.get('den') ?? '';
  switch (pr.type) {
    case 'skw':
      return `${pr.text}^{${num}}/_{${den}}`;
    case 'noBar':
      return `${pr.text}\\genfrac{}{}{0pt}{}{${num}}{${den}}`;
    case 'lin':
      return `${pr.text}{${num}}/{${den}}`;
    default:
      return `${pr.text}\\frac{${num}}{${den}}`;
  }
};

const renderFName = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const parts: string[] = [];
  const nameParts: string[] = [];

  const flushName = (): void => {
    if (nameParts.length === 0) return;
    const name = nameParts.join('');
    nameParts.length = 0;
    parts.push(FUNC_TEMPLATES[name] ?? `\\operatorname{${name}}(${FUNC_PLACE})`);
  };

  for (const entry of processChildrenList(element, namespaces)) {
    if (entry.kind === 'text' && entry.stag === 'r') {
      nameParts.push(entry.text);
    } else {
      flushName();
      parts.push(entry.kind === 'pr' ? entry.pr.text : entry.text);
    }
  }
  flushName();

  const combined = parts.join('');
  return combined.includes(FUNC_PLACE) ? combined : `${combined}${FUNC_PLACE}`;
};

const renderFunc = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts } = processChildrenMap(element, namespaces);
  const funcName = texts.get('fName') ?? FUNC_PLACE;
  const arg = texts.get('e') ?? '';
  return funcName.replace(FUNC_PLACE, () => arg);
};

const renderGroupChr = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts, prs } = processChildrenMap(element, namespaces);
  const pr = prs.get('groupChrPr') ?? EMPTY_PR;
  const prefix = (pr.chr !== undefined ? CHR[pr.chr] : undefined) ?? '\\underbrace{';
  return `${pr.text}${prefix}${texts.get('e') ?? ''}}`;
};

const renderRad = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts } = processChildrenMap(element, namespaces);
  const text = texts.get('e') ?? '';
  const deg = texts.get('deg') ?? '';
  return deg !== '' ? `\\sqrt[${deg}]{${text}}` : `\\sqrt{${text}}`;
};

const renderEqArr = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const rows: string[] = [];
  for (const entry of processChildrenList(element, namespaces, new Set(['e']))) {
    if (entry.kind === 'text') rows.push(entry.text);
  }
  return `\\begin{array}{c}${rows.join(BRK)}\\end{array}`;
};

const renderLimLow = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts } = processChildrenMap(element, namespaces, new Set(['e', 'lim']));
  const base = texts.get('e') ?? '';
  const lim = texts.get('lim') ?? '';
  const knownPrefix = LIM_FUNC_PREFIX[base];
  if (knownPrefix !== undefined) {
    return `${knownPrefix}_{${lim}}`;
  }
  return `\\underset{${lim}}{${base}}`;
};

const renderLimUpp = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const { texts } = processChildrenMap(element, namespaces, new Set(['e', 'lim']));
  const base = texts.get('e') ?? '';
  const lim = texts.get('lim') ?? '';
  return `\\overset{${lim}}{${base}}`;
};

const renderLim = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string =>
  processChildrenText(element, namespaces).replaceAll('\\rightarrow', '\\to');

const renderMatrix = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const rows: string[] = [];
  for (const entry of processChildrenList(element, namespaces)) {
    if (entry.kind === 'text' && entry.stag === 'mr') {
      rows.push(entry.text);
    }
  }
  return `\\begin{matrix}${rows.join(BRK)}\\end{matrix}`;
};

const renderMatrixRow = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const cells: string[] = [];
  for (const entry of processChildrenList(element, namespaces, new Set(['e']))) {
    if (entry.kind === 'text') cells.push(entry.text);
  }
  return cells.join(ALN);
};

const renderNary = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  let bigOp = '';
  const parts: string[] = [];
  for (const entry of processChildrenList(element, namespaces)) {
    if (entry.kind === 'pr' && entry.stag === 'naryPr') {
      if (entry.pr.chr !== undefined) {
        bigOp = CHR_BO[entry.pr.chr] ?? entry.pr.chr;
      }
    } else if (entry.kind === 'text') {
      parts.push(entry.text);
    }
  }
  return `${bigOp}${parts.join('')}`;
};

const renderRun = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string => {
  const elNamespaces = collectNamespaces(element, namespaces);
  let raw = '';
  for (const child of element.children) {
    if (child.kind !== 'element') continue;
    if (!isOmmlElement(child.element, elNamespaces)) continue;
    if (exactLocalName(child.element.tag) === 't') {
      raw += elementTextRaw(child.element);
    }
  }
  if (raw === '') return '';
  let translated = '';
  for (const ch of raw) {
    translated += T_SYMBOLS[ch] ?? ch;
  }
  return escapeLatex(translated);
};

const renderOmmlTag = (
  element: XmlElement,
  stag: string,
  namespaces: ReadonlyMap<string, string>,
): string | undefined => {
  switch (stag) {
    case 'acc':
      return renderAcc(element, namespaces);
    case 'r':
      return renderRun(element, namespaces);
    case 'bar':
      return renderBar(element, namespaces);
    case 'sub':
      return `_{${processChildrenText(element, namespaces)}}`;
    case 'sup':
      return `^{${processChildrenText(element, namespaces)}}`;
    case 'f':
      return renderF(element, namespaces);
    case 'func':
      return renderFunc(element, namespaces);
    case 'fName':
      return renderFName(element, namespaces);
    case 'groupChr':
      return renderGroupChr(element, namespaces);
    case 'd':
      return renderD(element, namespaces);
    case 'rad':
      return renderRad(element, namespaces);
    case 'eqArr':
      return renderEqArr(element, namespaces);
    case 'limLow':
      return renderLimLow(element, namespaces);
    case 'limUpp':
      return renderLimUpp(element, namespaces);
    case 'lim':
      return renderLim(element, namespaces);
    case 'm':
      return renderMatrix(element, namespaces);
    case 'mr':
      return renderMatrixRow(element, namespaces);
    case 'nary':
      return renderNary(element, namespaces);
    case 'sPre':
      return undefined;
    default:
      if (DIRECT_TAGS.has(stag)) {
        return processChildrenText(element, namespaces);
      }
      return undefined;
  }
};

/** Pure OMML `<m:oMath>` to LaTeX converter matching upstream markitdown v0.1.10 (OD-7, D1, D24, I1). */
export const ommlToLatex = (
  oMathElement: XmlElement,
  inheritedNamespaces: ReadonlyMap<string, string> = new Map(),
): string => {
  const namespaces = collectNamespaces(oMathElement, inheritedNamespaces);
  return processChildrenText(oMathElement, namespaces);
};
