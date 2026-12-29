import { describe, expect, it } from 'vitest';
import { ommlToLatex } from './omml.ts';
import { parseXml } from './xml.ts';

const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

const renderOmml = (innerXml: string, prefix = 'm'): string => {
  const xml = `<${prefix}:oMath xmlns:${prefix}="${OMML_NS}">${innerXml}</${prefix}:oMath>`;
  const parsed = parseXml(xml);
  if (!parsed.ok) throw new Error(`test XML failed to parse: ${parsed.error}`);
  return ommlToLatex(parsed.value);
};

describe('ommlToLatex (OD-7, D24)', () => {
  it('converts fractions, delimiters, superscripts, and subscripts matching upstream equations.docx (OD-7, D24)', () => {
    const latex = renderOmml(`
      <m:f>
        <m:fPr/>
        <m:num><m:r><m:t>m</m:t></m:r><m:r><m:t>λ</m:t></m:r></m:num>
        <m:den><m:r><m:t>a</m:t></m:r></m:den>
      </m:f>
      <m:r><m:t>=</m:t></m:r>
      <m:d>
        <m:dPr/>
        <m:e>
          <m:r><m:t>550×10</m:t></m:r>
          <m:sSup>
            <m:e><m:r><m:t/></m:r></m:e>
            <m:sup><m:r><m:t>-6</m:t></m:r></m:sup>
          </m:sSup>
        </m:e>
      </m:d>
    `);

    expect(latex).toBe('\\frac{mλ}{a}=\\left(550×10^{-6}\\right)');
  });

  it('converts radicals with and without degree, n-ary operators, and scripts (OD-7, D24)', () => {
    const sqrtOnly = renderOmml('<m:rad><m:e><m:r><m:t>x+1</m:t></m:r></m:e></m:rad>');
    expect(sqrtOnly).toBe('\\sqrt{x+1}');

    const cubeRoot = renderOmml(
      '<m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad>',
    );
    expect(cubeRoot).toBe('\\sqrt[3]{x}');

    const sum = renderOmml(`
      <m:nary>
        <m:naryPr><m:chr m:val="∑"/></m:naryPr>
        <m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>
        <m:sup><m:r><m:t>n</m:t></m:r></m:sup>
        <m:e><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub></m:e>
      </m:nary>
    `);
    expect(sum).toBe('\\sum_{i=1}^{n}x_{i}');
  });

  it('converts matrices, equation arrays, accents, bars, groupChr, functions, and limits (OD-7, D24)', () => {
    const matrix = renderOmml(`
      <m:m>
        <m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>2</m:t></m:r></m:e></m:mr>
        <m:mr><m:e><m:r><m:t>3</m:t></m:r></m:e><m:e><m:r><m:t>4</m:t></m:r></m:e></m:mr>
      </m:m>
    `);
    expect(matrix).toBe('\\begin{matrix}1&2\\\\3&4\\end{matrix}');

    const eqArr = renderOmml(`
      <m:eqArr>
        <m:e><m:r><m:t>a=1</m:t></m:r></m:e>
        <m:e><m:r><m:t>b=2</m:t></m:r></m:e>
      </m:eqArr>
    `);
    expect(eqArr).toBe('\\begin{array}{c}a=1\\\\b=2\\end{array}');

    const accentAndBar = renderOmml(`
      <m:acc><m:accPr><m:chr m:val="\u20d7"/></m:accPr><m:e><m:r><m:t>v</m:t></m:r></m:e></m:acc>
      <m:r><m:t>+</m:t></m:r>
      <m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:bar>
      <m:r><m:t>+</m:t></m:r>
      <m:groupChr><m:groupChrPr><m:chr m:val="\u23de"/></m:groupChrPr><m:e><m:r><m:t>a+b</m:t></m:r></m:e></m:groupChr>
    `);
    expect(accentAndBar).toBe('\\vec{v}+\\underline{x}+\\overbrace{a+b}');

    const funcAndLimits = renderOmml(`
      <m:func>
        <m:fName><m:r><m:t>s</m:t></m:r><m:r><m:t>in</m:t></m:r></m:fName>
        <m:e><m:r><m:t>x</m:t></m:r></m:e>
      </m:func>
      <m:r><m:t>+</m:t></m:r>
      <m:limLow>
        <m:e><m:r><m:t>lim</m:t></m:r></m:e>
        <m:lim><m:r><m:t>x→∞</m:t></m:r></m:lim>
      </m:limLow>
      <m:limUpp>
        <m:e><m:r><m:t>A</m:t></m:r></m:e>
        <m:lim><m:r><m:t>def</m:t></m:r></m:lim>
      </m:limUpp>
    `);
    expect(funcAndLimits).toBe('\\sin(x)+\\lim_{x\\to \\infty }\\overset{def}{A}');
  });

  it('escapes LaTeX special characters, translates Unicode math letters, and handles custom namespace prefixes (OD-7, D24)', () => {
    const latex = renderOmml('<math:r><math:t>\u{1d6fc}+\u{1d465}_1%#</math:t></math:r>', 'math');
    expect(latex).toBe('\\alpha +x\\_1\\%\\#');
  });

  it('tolerates omitted property children (*Pr), empty runs, custom delimiter brackets, and unknown limLow bases cleanly (OD-7, D24)', () => {
    const latex = renderOmml(`
      <m:f><m:num><m:r/></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>
      <m:acc><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc>
      <m:bar><m:e><m:r><m:t>y</m:t></m:r></m:e></m:bar>
      <m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val=""/></m:dPr><m:e><m:r><m:t>z</m:t></m:r></m:e></m:d>
      <m:limLow><m:e><m:r><m:t>argmax</m:t></m:r></m:e><m:lim><m:r><m:t>k</m:t></m:r></m:lim></m:limLow>
    `);
    expect(latex).toBe('\\frac{}{2}\\hat{x}\\overline{y}\\left[z\\right.\\underset{k}{argmax}');
  });

  it("does not corrupt $' or $` replacement patterns inside <m:func><m:e> arguments (OD-7, D24)", () => {
    const withPrime = renderOmml(
      "<m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>$'</m:t></m:r></m:e></m:func>",
    );
    expect(withPrime).toBe("\\sin(\\$')");

    const withBacktick = renderOmml(
      '<m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>$`</m:t></m:r></m:e></m:func>',
    );
    expect(withBacktick).toBe('\\sin(\\$`)');
  });
});
