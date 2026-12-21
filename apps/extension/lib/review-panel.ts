// Shared DOM signals select the visible panel only. Credentials and reviewer
// details stay in their respective transports. Only the widget publishes an
// environment ID, already available through its public configuration.
const widgetChanged = 'reporty-widget-changed';
const extensionChanged = 'reporty-extension-changed';

export function publishWidget(host: HTMLElement, environmentId?: string) {
  host.dataset.enabled = String(Boolean(environmentId));
  if (host.dataset.environmentId === environmentId) return;
  if (environmentId) host.dataset.environmentId = environmentId;
  else delete host.dataset.environmentId;
  document.dispatchEvent(new Event(widgetChanged));
}

export function watchWidget(update: () => void) {
  document.addEventListener(widgetChanged, update);
  return () => document.removeEventListener(widgetChanged, update);
}

export function activateExtensionPanel(host: HTMLElement, connectedEnvironment?: string) {
  const widgetEnvironment = document.getElementById('reporty-widget')?.dataset.environmentId;
  const active = Boolean(connectedEnvironment && (!widgetEnvironment || widgetEnvironment === connectedEnvironment));
  if (host.dataset.active !== String(active)) {
    host.dataset.active = String(active);
    document.dispatchEvent(new Event(extensionChanged));
  }
  return active;
}

export function extensionPanelActive() {
  const overlay = document.getElementById('reporty-overlay');
  // An older extension only places its host on the page, without an active flag.
  return Boolean(overlay && overlay.dataset.active !== 'false');
}

export function watchExtension(update: () => void) {
  document.addEventListener(extensionChanged, update);
  return () => document.removeEventListener(extensionChanged, update);
}
