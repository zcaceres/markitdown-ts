import type { Command } from '../command.ts';
import { clock } from './clock.ts';
import { convertCommand, registerConverterCommand, supportedFormatsCommand } from './conversion.ts';
import { pdfExtractorCommand } from './pdf-extractor.ts';

/**
 * Every harness command, by the name you type. Each context's domain commands live in `./<context>.ts`, and each
 * external system's world commands in `./<system>.ts`. `help` and `reset` belong to the session.
 */
export const commands: Readonly<Record<string, Command>> = {
  clock,
  convert: convertCommand,
  'pdf-extractor': pdfExtractorCommand,
  'register-converter': registerConverterCommand,
  'supported-formats': supportedFormatsCommand,
};
