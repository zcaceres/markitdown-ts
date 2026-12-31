import { createHash } from 'node:crypto';
import { z } from 'zod';

export type UpstreamVector = {
  readonly filename: string;
  readonly mediaType?: string;
  readonly extension?: string;
  readonly charset?: string;
  readonly url?: string;
  readonly keepDataUris?: boolean;
  readonly styleMap?: string | readonly string[];
  readonly mustInclude: readonly string[];
  readonly mustNotInclude: readonly string[];
  readonly expectUnsupported?: true;
  readonly requiresShiftJisIcu?: true;
};

export const EXPECTED_UPSTREAM_REF = 'v0.1.10';

export const UpstreamManifestSchema = z.object({
  ref: z.string(),
  files: z.array(
    z.object({
      filename: z.string(),
      bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
});

export type UpstreamManifest = z.infer<typeof UpstreamManifestSchema>;

/** Validate upstream fixture manifest against expected ref, exact 1-to-1 vector filenames, and SHA-256 digests (D22). */
export const validateUpstreamManifest = (
  rawManifest: unknown,
  vectors: readonly UpstreamVector[],
  readFixture: (filename: string) => Uint8Array,
): string[] => {
  const parsed = UpstreamManifestSchema.safeParse(rawManifest);
  if (!parsed.success) {
    return [`invalid manifest schema: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`];
  }

  const manifest = parsed.data;
  const failures: string[] = [];

  if (manifest.ref !== EXPECTED_UPSTREAM_REF) {
    failures.push(`manifest ref "${manifest.ref}" !== expected "${EXPECTED_UPSTREAM_REF}"`);
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entry of manifest.files) {
    if (seen.has(entry.filename)) {
      duplicates.add(entry.filename);
    } else {
      seen.add(entry.filename);
    }
  }
  for (const filename of duplicates) {
    failures.push(`manifest contains duplicate entry for "${filename}"`);
  }

  const expectedFiles = new Set(vectors.map((vector) => vector.filename));
  for (const filename of expectedFiles) {
    if (!seen.has(filename)) {
      failures.push(`manifest missing vector fixture "${filename}"`);
    }
  }
  for (const filename of seen) {
    if (!expectedFiles.has(filename)) {
      failures.push(`manifest contains unexpected fixture "${filename}"`);
    }
  }

  const checked = new Set<string>();
  for (const entry of manifest.files) {
    if (checked.has(entry.filename)) continue;
    checked.add(entry.filename);
    let bytes: Uint8Array;
    try {
      bytes = readFixture(entry.filename);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      failures.push(`${entry.filename}: unable to read fixture (${detail})`);
      continue;
    }
    if (bytes.byteLength !== entry.bytes) {
      failures.push(`${entry.filename}: byte length ${bytes.byteLength} !== manifest ${entry.bytes}`);
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== entry.sha256) {
      failures.push(`${entry.filename}: sha256 mismatch`);
    }
  }

  return failures;
};

const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const DOCX_CORE_STRINGS: readonly string[] = [
  '314b0a30-5b04-470b-b9f7-eed2c2bec74a',
  '49e168b7-d2ae-407f-a055-2167576f39a1',
  '## d666f1f7-46cb-42bd-9a39-9a39cf2a509f',
  '# Abstract',
  '# Introduction',
  'AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation',
];

const PPTX_CORE_STRINGS: readonly string[] = [
  '2cdda5c8-e50e-4db4-b5f0-9722a649f455',
  '04191ea8-5c73-4215-a1d3-1cfb43aaaf12',
  '44bf7d06-5e7a-4a40-a2e1-a2e42ef28c8a',
  '1b92870d-e3b5-4e65-8153-919f4ff45592',
  'AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation',
  'a3f6004b-6f4f-4ea8-bee3-3741f4dc385f',
  '2003',
];

/** Upstream microsoft/markitdown v0.1.10 GENERAL_TEST_VECTORS for synced formats (D22). */
export const CORE_UPSTREAM_VECTORS: readonly UpstreamVector[] = [
  {
    filename: 'test_blog.html',
    mediaType: 'text/html',
    charset: 'utf-8',
    url: 'https://microsoft.github.io/autogen/blog/2023/04/21/LLM-tuning-math',
    mustInclude: [
      'Large language models (LLMs) are powerful tools that can generate natural language texts for various applications, such as chatbots, summarization, translation, and more. GPT-4 is currently the state of the art LLM in the world. Is model selection irrelevant? What about inference parameters?',
      'an example where high cost can easily prevent a generic complex',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'test_mskanji.csv',
    mediaType: 'text/csv',
    charset: 'cp932',
    mustInclude: [
      '| 名前 | 年齢 | 住所 |',
      '| --- | --- | --- |',
      '| 佐藤太郎 | 30 | 東京 |',
      '| 三木英子 | 25 | 大阪 |',
      '| 髙橋淳 | 35 | 名古屋 |',
    ],
    mustNotInclude: [],
    requiresShiftJisIcu: true,
  },
  {
    filename: 'test.json',
    mediaType: 'application/json',
    charset: 'ascii',
    mustInclude: ['5b64c88c-b3c3-4510-bcb8-da0b200602d8', '9700dc99-6685-40b4-9a3a-5e406dcb37f3'],
    mustNotInclude: [],
  },
  {
    filename: 'json_late_non_ascii.json',
    mediaType: 'application/json',
    charset: 'utf-8',
    mustInclude: [
      '5b64c88c-b3c3-4510-bcb8-da0b200602d8',
      '9700dc99-6685-40b4-9a3a-5e406dcb37f3',
      '"notes": "Late Unicode: café, 日本語, 😀"',
    ],
    mustNotInclude: ['\ufffd', 'cafÃ©'],
  },
  {
    filename: 'test_rss.xml',
    mediaType: 'text/xml',
    charset: 'utf-8',
    mustInclude: [
      '# The Official Microsoft Blog',
      '## Ignite 2024: Why nearly 70% of the Fortune 500 now use Microsoft 365 Copilot',
      'In the case of AI, it is absolutely true that the industry is moving incredibly fast',
    ],
    mustNotInclude: ['<rss', '<feed'],
  },
  {
    filename: 'test_notebook.ipynb',
    mediaType: 'application/json',
    charset: 'ascii',
    mustInclude: ['# Test Notebook', '```python', 'print("markitdown")', '```', '## Code Cell Below'],
    mustNotInclude: ['nbformat', 'nbformat_minor'],
  },
  {
    filename: 'test.epub',
    mediaType: 'application/epub+zip',
    mustInclude: [
      '**Authors:** Test Author',
      'A test EPUB document for MarkItDown testing',
      '# Chapter 1: Test Content',
      'This is a **test** paragraph with some formatting',
      '* A bullet point',
      '* Another point',
      '# Chapter 2: More Content',
      '*different* style',
      '> This is a blockquote for testing',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'test.docx',
    mediaType: DOCX_MEDIA_TYPE,
    mustInclude: [...DOCX_CORE_STRINGS, 'data:image/png;base64...'],
    mustNotInclude: ['data:image/png;base64,iVBORw0KGgoAAAANSU'],
  },
  {
    filename: 'equations.docx',
    mediaType: DOCX_MEDIA_TYPE,
    mustInclude: ['$m=1$', '$$\\frac{a}{λ}=\\frac{m}{sin\u2061θ}=\\frac{1}{sin\u206145.0^{∘}}=1.41.$$'],
    mustNotInclude: [],
  },
  {
    filename: 'rlink.docx',
    mediaType: DOCX_MEDIA_TYPE,
    keepDataUris: true,
    mustInclude: ['Testing Linked Images'],
    mustNotInclude: ['ZGU2NTgyMjUtNTY5ZS00ZTNkLTllZDItY2ZiNmFiZjk'],
  },
  {
    filename: 'test_with_comment.docx',
    mediaType: DOCX_MEDIA_TYPE,
    styleMap: 'comment-reference => ',
    mustInclude: [
      ...DOCX_CORE_STRINGS,
      'This is a test comment. 12df-321a',
      'Yet another comment in the doc. 55yiyi-asd09',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'test.xlsx',
    mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    mustInclude: [
      '## 09060124-b5e7-4717-9d07-3c046eb',
      '6ff4173b-42a5-4784-9b19-f49caff4d93d',
      'affc7dad-52dc-4b98-9b5d-51e65d8a8ad0',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'test.xls',
    mediaType: 'application/vnd.ms-excel',
    mustInclude: [
      '## 09060124-b5e7-4717-9d07-3c046eb',
      '6ff4173b-42a5-4784-9b19-f49caff4d93d',
      'affc7dad-52dc-4b98-9b5d-51e65d8a8ad0',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'test.pptx',
    mediaType: PPTX_MEDIA_TYPE,
    mustInclude: [...PPTX_CORE_STRINGS, '![This phrase of the caption is Human-written.](Picture4.jpg)'],
    mustNotInclude: ['data:image/jpeg;base64,/9j/4AAQSkZJRgABAQE'],
  },
  {
    filename: 'pptx_empty_title_run.pptx',
    mediaType: PPTX_MEDIA_TYPE,
    mustInclude: [
      'AutoGen: Enabling Next-Gen LLM Applications',
      'Text after empty shape',
      'Preserved body text',
      '### Notes:\nPreserved speaker notes',
    ],
    mustNotInclude: ['Preserved slide title', 'None'],
  },
  {
    filename: 'pptx_empty_body_run.pptx',
    mediaType: PPTX_MEDIA_TYPE,
    mustInclude: [
      'AutoGen: Enabling Next-Gen LLM Applications',
      'Text after empty shape',
      '# Preserved slide title',
      '### Notes:\nPreserved speaker notes',
    ],
    mustNotInclude: ['Preserved body text', 'None'],
  },
  {
    filename: 'pptx_notes_empty_run.pptx',
    mediaType: PPTX_MEDIA_TYPE,
    mustInclude: [
      'AutoGen: Enabling Next-Gen LLM Applications',
      'Text after empty shape',
      '# Preserved slide title',
      'Preserved body text',
    ],
    mustNotInclude: ['Preserved speaker notes', 'None'],
  },
  {
    filename: 'pptx_notes_missing_body_frame.pptx',
    mediaType: PPTX_MEDIA_TYPE,
    mustInclude: [
      'AutoGen: Enabling Next-Gen LLM Applications',
      'Text after empty shape',
      '# Preserved slide title',
      'Preserved body text',
    ],
    mustNotInclude: ['Preserved speaker notes', 'None'],
  },
  {
    filename: 'test_svg_no_fallback.pptx',
    mediaType: PPTX_MEDIA_TYPE,
    mustInclude: ['![Red square SVG](Picture1.jpg)'],
    mustNotInclude: ['data:image/svg+xml;base64,'],
  },
  {
    filename: 'test_outlook_msg.msg',
    mediaType: 'application/vnd.ms-outlook',
    mustInclude: [
      '# Email Message',
      '**From:** test.sender@example.com',
      '**To:** test.recipient@example.com',
      '**Subject:** Test Email Message',
      '## Content',
      'This is the body of the test email message',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'test.pdf',
    mediaType: 'application/pdf',
    mustInclude: ['While there is contemporaneous exploration of multi-agent approaches'],
    mustNotInclude: [],
  },
  {
    filename: 'pdf_cleanup_plain.pdf',
    mediaType: 'application/pdf',
    mustInclude: ['While there is contemporaneous exploration of multi-agent approaches'],
    mustNotInclude: ['ZAVA AUTO REPAIR', '| Customer Information |'],
  },
  {
    filename: 'pdf_cleanup_form.pdf',
    mediaType: 'application/pdf',
    mustInclude: ['ZAVA AUTO REPAIR', '| Customer Information |', 'Gabriel Diaz', '| GRAND TOTAL', '5,738'],
    mustNotInclude: ['While there is contemporaneous exploration'],
  },
  {
    filename: 'pdf_cleanup_mixed.pdf',
    mediaType: 'application/pdf',
    mustInclude: [
      'ZAVA AUTO REPAIR',
      '| Customer Information |',
      'Gabriel Diaz',
      '| GRAND TOTAL',
      '5,738',
      'While there is contemporaneous exploration of multi-agent approaches',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'SPARSE-2024-INV-1234_borderless_table.pdf',
    mediaType: 'application/pdf',
    mustInclude: [
      'Prepared By: Sarah Martinez',
      '| Product Code',
      'SKU-8847',
      'Variance Analysis:',
      'Extended Inventory Review:',
      'Recommendations:',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'REPAIR-2022-INV-001_multipage.pdf',
    mediaType: 'application/pdf',
    mustInclude: [
      'ZAVA AUTO REPAIR',
      '| Customer Information |',
      'Gabriel Diaz',
      'Grand Cherokee',
      '5,738',
      'Bruce Wayne',
      'Batmobile',
      '211,522',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'RECEIPT-2024-TXN-98765_retail_purchase.pdf',
    mediaType: 'application/pdf',
    mustInclude: [
      'TECHMART ELECTRONICS',
      'TXN: TXN-98765-2024',
      'AUDIO-5521',
      'SUBTOTAL',
      '$821.14',
      'PAYMENT METHOD',
      'REWARDS MEMBER',
      'RETURN POLICY',
    ],
    mustNotInclude: ['| ---'],
  },
  {
    filename: 'movie-theater-booking-2024.pdf',
    mediaType: 'application/pdf',
    mustInclude: [
      'BOOKING ORDER',
      '2024-12-5678',
      'Holiday Movie Marathon Package',
      'STARLIGHT CINEMAS',
      'Premier Entertainment Group',
      'Universal Studios Distribution',
      '$12,500.00',
      'Holiday Spectacular',
      'IMAX 3D',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'masterformat_partial_numbering.pdf',
    mediaType: 'application/pdf',
    mustInclude: [
      'RFP for Construction Management Services',
      'Section 00 00 43',
      'Instructions to Respondents',
      'Ken Sargent House',
      'INTENT',
      'Request for Proposal',
      'KEN SARGENT HOUSE',
      'GRANDE PRAIRIE, ALBERTA',
      'Section 00 00 45',
    ],
    mustNotInclude: [],
  },
  {
    filename: 'MEDRPT-2024-PAT-3847_medical_report_scan.pdf',
    mediaType: 'application/pdf',
    mustInclude: [],
    mustNotInclude: [],
  },
  {
    filename: 'random.bin',
    mustInclude: [],
    mustNotInclude: [],
    expectUnsupported: true,
  },
];

/** Detect whether the host runtime's WHATWG TextDecoder supports Shift_JIS / windows-31j (D18). */
export const hostSupportsShiftJis = (): boolean => {
  try {
    new TextDecoder('windows-31j');
    return true;
  } catch {
    return false;
  }
};
