/**
 * Optional live dynamic-import delegation helper for sibling Sovereign packages.
 * Allows sovereign-accounting to keep zero external runtime dependencies while
 * seamlessly delegating to any locally installed sovereign-* sibling package.
 */
import type { SuitePackageStatus } from './types.ts';

interface SiblingDescriptor {
  readonly name: string;
  readonly role: string;
}

/** Canonical list of the 8 sibling Sovereign packages integrated into sovereign-accounting. */
export const SOVEREIGN_SUITE_PACKAGES: readonly SiblingDescriptor[] = [
  { name: 'sovereign-file-intake', role: 'Magic-byte sniffing & drop-anything file router' },
  { name: 'sovereign-pdf-extract', role: 'Local-first PDF text extraction & review flags' },
  { name: 'sovereign-pdf-to-xlsx', role: 'PDF bank statement table parser & balance math check' },
  { name: 'sovereign-ooxml-text-extract', role: 'OOXML (.docx/.xlsx/.pptx) text & fidelity scoring' },
  { name: 'sovereign-legacy-office-extract', role: 'Legacy OLE2 (.doc/.xls/.ppt) binary extraction' },
  { name: 'sovereign-model-router', role: 'Local-first GPU/Ollama & airgapped BYOK model routing' },
  { name: 'sovereign-rag', role: 'Hybrid BM25 + exact-phrase client binder retrieval' },
  { name: 'sovereign-tax-export', role: 'US tax-prep export bridge (.txf, Schedule C, Form 8949)' },
];

/**
 * Attempts to dynamically import an optional sibling package by specifier.
 * Returns null when the optional package is not installed in the host environment.
 */
export async function tryLoadSiblingModule(
  specifier: string,
): Promise<Record<string, unknown> | null> {
  if (specifier.trim() === '') return null;
  try {
    const loaded: unknown = await import(specifier);
    if (typeof loaded === 'object' && loaded !== null) {
      return loaded as Record<string, unknown>;
    }
    return null;
  } catch {
    // intentional-fallback: sibling package is optional; built-in zero-dep engine handles the request.
    return null;
  }
}

/** Probes all 8 Sovereign suite sibling packages and reports built-in vs delegated mode. */
export async function probeSuiteStatus(
  isInstalled: (spec: string) => Promise<boolean> = async (s) => (await tryLoadSiblingModule(s)) !== null,
): Promise<readonly SuitePackageStatus[]> {
  const results = await Promise.all(
    SOVEREIGN_SUITE_PACKAGES.map(async (pkg): Promise<SuitePackageStatus> => {
      const externalInstalled = await isInstalled(pkg.name);
      return {
        name: pkg.name,
        role: pkg.role,
        builtIn: true,
        externalInstalled,
        mode: externalInstalled ? 'delegated' : 'built-in',
      };
    }),
  );
  return results;
}
