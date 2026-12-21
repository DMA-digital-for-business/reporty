export const previewCommand = 'REPORTY_PREVIEW';
type Send = (message: { type: typeof previewCommand; environmentId: string }) => Promise<{ ok: boolean; error?: string } | undefined>;

export async function openExtensionPreview(environmentId: string, send: Send) {
  let response;
  try {
    response = await send({ type: previewCommand, environmentId });
  } catch {
    throw new Error('Collegamento con Reporty interrotto. Aggiorna la pagina del sito.');
  }
  if (response?.ok) return;
  // Older workers route every unknown command to their popup guard. Never
  // retry under the widget identity, which can have different permissions.
  if (response?.error === 'Popup required' || response?.error === 'Unknown message') {
    throw new Error('Ricarica Reporty dalla pagina delle estensioni del browser, poi aggiorna il sito.');
  }
  throw new Error(response?.error ?? 'Dashboard non disponibile.');
}
