import { describe, expect, it } from 'vitest';
import { createSession } from './session.ts';

describe('a harness session', () => {
  it('names an unknown command', async () => {
    expect(await createSession().exec('teleport')).toEqual(['error: unknown command "teleport"; try help']);
    expect(await createSession().exec('toString')).toEqual(['error: unknown command "toString"; try help']);
  });

  it('ignores blank lines and comments', async () => {
    expect(await createSession().exec('   ')).toEqual([]);
    expect(await createSession().exec('# a note')).toEqual([]);
  });

  it('lists every command, by who does it', async () => {
    const help = await createSession().exec('help');
    expect(help.indexOf('What users do:')).toBeLessThan(help.indexOf('What the world does:'));
    expect(help).toContain('  clock | clock advance <30m|3h|14d> | clock set <ISO time>');
  });

  it('starts the world over on reset', async () => {
    const session = createSession();
    await session.exec('clock advance 1d');
    expect(await session.exec('reset')).toEqual(['the world is back to its fixtures']);
    expect(await session.exec('clock')).toEqual(['2026-01-05T09:00:00.000Z']);
  });

  it('rejects missing structured flag values instead of consuming adjacent flags', async () => {
    const session = createSession();

    expect(
      await session.exec(
        'convert --ext --keep-data-uris --media-type text/html --text <img\\salt="Logo"\\ssrc="data:image/png;base64,AAAA==">',
      ),
    ).toEqual(['error: missing value for --ext']);
    expect(
      await session.exec(
        'convert --media-type --keep-data-uris --ext .html --text <img\\salt="Logo"\\ssrc="data:image/png;base64,AAAA==">',
      ),
    ).toEqual(['error: missing value for --media-type']);
    expect(await session.exec('convert --charset --keep-data-uris --ext .txt --text hello')).toEqual([
      'error: missing value for --charset',
    ]);
    expect(await session.exec('convert --hex --ext .txt')).toEqual(['error: missing value for --hex']);
    expect(
      await session.exec('register-converter Demo --priority specific --ext --media-type text/plain --template hi'),
    ).toEqual(['error: missing value for --ext']);
    expect(await session.exec('register-converter Demo --priority specific --media-type --template hi')).toEqual([
      'error: missing value for --media-type',
    ]);
  });

  it('rejects conflicting or duplicate --text, --hex, and --fixture payload flags while allowing dashed free-text payloads', async () => {
    const session = createSession();

    expect(await session.exec('convert --ext .txt --text hello --hex 776f726c64')).toEqual([
      'error: specify only one of --text, --hex, or --fixture',
    ]);
    expect(await session.exec('convert --ext .txt --hex 776f726c64 --text hello')).toEqual([
      'error: specify only one of --text, --hex, or --fixture',
    ]);
    expect(await session.exec('convert --ext .txt --text first --text second')).toEqual([
      'error: specify only one of --text, --hex, or --fixture',
    ]);
    expect(await session.exec('convert --ext .txt --hex 61 --hex 62')).toEqual([
      'error: specify only one of --text, --hex, or --fixture',
    ]);
    expect(await session.exec('convert --fixture test.epub --text hello')).toEqual([
      'error: specify only one of --text, --hex, or --fixture',
    ]);
    expect(await session.exec('convert --fixture ../secret.txt')).toEqual([
      'error: invalid fixture name: "../secret.txt"',
    ]);
    expect(await session.exec('convert --max-member-bytes 0 --fixture test.epub')).toEqual([
      'error: invalid value for --max-member-bytes: "0"',
    ]);
    expect(await session.exec('convert --max-ratio abc --fixture test.epub')).toEqual([
      'error: invalid value for --max-ratio: "abc"',
    ]);

    expect(await session.exec('convert --ext .txt --text --heading')).toEqual(['status: ok', 'markdown: "--heading"']);
    expect(await session.exec('convert --ext .txt --text ---')).toEqual(['status: ok', 'markdown: "---"']);
    expect(
      await session.exec('register-converter Dashed --priority specific --ext .dash --template ---\\n{{text}}'),
    ).toEqual(['registered: Dashed (specific)']);
    expect(await session.exec('convert --ext .dash --text body')).toEqual(['status: ok', 'markdown: "---\\nbody"']);
  });

  it('forwards repeatable --style-map rules to DOCX conversion and rejects missing values (OD-8, D24)', async () => {
    const session = createSession();

    expect(await session.exec('convert --style-map --fixture test_with_comment.docx')).toEqual([
      'error: missing value for --style-map',
    ]);

    const withComment = await session.exec(
      'convert --style-map comment-reference\\s=>\\s --fixture test_with_comment.docx',
    );
    expect(withComment[0]).toBe('status: ok');
    expect(withComment[1]).toContain('This is a test comment. 12df-321a');
    expect(withComment[1]).toContain('Yet another comment in the doc. 55yiyi-asd09');
  });
});
