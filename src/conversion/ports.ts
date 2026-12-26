import type { ConverterRegistry } from './nouns.ts';

/** Shell port for reading and saving the active converter registry. */
export type ReadRegistry = () => ConverterRegistry;
export type SaveRegistry = (registry: ConverterRegistry) => void;
