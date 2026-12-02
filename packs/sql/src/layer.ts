import { readFileSync } from 'node:fs';
import type { BrokerHandle } from '@wingman/pack-kit';
import {
  compileAllowedValues,
  type LoadedLayer,
  layerSchemas,
  loadSemanticLayer,
  type PlannerOutput,
  padOutput,
  type RetrievalConfig,
  withoutDisabledJoins,
} from '@wingman/semantic';
import { WingmanError } from '@wingman/shared';
import { parse } from 'yaml';

export interface SqlConfig {
  semanticLayerPath: string;
  mode: 'strict';
  maxRows: number;
  fewShotPath?: string;
  disabledJoins?: string[];
  retrieval?: RetrievalConfig;
}

// The layer is deployment configuration: loaded once per path and checked against the live catalog.
const layers = new Map<string, Promise<LoadedLayer>>();

export function getLayer(config: SqlConfig, broker: BrokerHandle): Promise<LoadedLayer> {
  let p = layers.get(config.semanticLayerPath);
  if (!p) {
    p = (async () => {
      return loadSemanticLayer(config.semanticLayerPath, await broker.catalog(layerSchemas(config.semanticLayerPath)));
    })();
    layers.set(config.semanticLayerPath, p);
    p.catch(() => layers.delete(config.semanticLayerPath));
  }
  return p;
}

/** Apply per-tenant runtime disabled joins (11 §2.4) without mutating the cached layer. */
export async function effectiveLayer(config: SqlConfig, broker: BrokerHandle): Promise<LoadedLayer> {
  const loaded = await getLayer(config, broker);
  return config.disabledJoins?.length ? withoutDisabledJoins(loaded, new Set(config.disabledJoins)) : loaded;
}

export const allowedValuesFor = (loaded: LoadedLayer, broker: BrokerHandle) => (dimension: string) =>
  broker.allowedValues(dimension, compileAllowedValues(loaded, dimension));

export function requireBroker(broker: BrokerHandle | undefined): BrokerHandle {
  if (!broker) throw new WingmanError('PACK_INVALID', 'the sql pack needs a database connection');
  return broker;
}

export interface FewShot {
  question: string;
  output: PlannerOutput;
}

export function loadFewShots(path: string | undefined): FewShot[] {
  if (!path) return [];
  const doc = parse(readFileSync(path, 'utf8')) as {
    items: { question: string; output: Parameters<typeof padOutput>[0] }[];
  };
  return doc.items.map((i) => ({ question: i.question, output: padOutput(i.output) }));
}
