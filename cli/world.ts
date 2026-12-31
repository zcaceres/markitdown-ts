import { type ClockMock, createClockMock } from '../src/integrations/clock/mock.ts';
import { createPdfExtractorMock, type PdfExtractorMock } from '../src/integrations/pdf/mock.ts';
import { createDefaultRegistry, createRegistryMock, type RegistryMock } from '../src/integrations/registry/mock.ts';

/**
 * The outside world, as the harness plays it: one in-memory mock per external system, each in
 * `src/integrations/<system>/mock.ts`, starting from its fixtures. A mock implements the ports the contexts declare and
 * adds the controls that world commands drive (`clock advance 14d`, `payments decline-next`). Contexts never see the world;
 * a command hands each verb or query only the ports and payloads it needs.
 */
export type World = {
  readonly clock: ClockMock;
  readonly pdfExtractor: PdfExtractorMock;
  readonly registry: RegistryMock;
};

export const createWorld = (): World => {
  const pdfExtractor = createPdfExtractorMock();
  return {
    clock: createClockMock(),
    pdfExtractor,
    registry: createRegistryMock(createDefaultRegistry(pdfExtractor.extract)),
  };
};
