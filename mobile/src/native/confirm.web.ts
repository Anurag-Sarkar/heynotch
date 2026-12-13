// Web preview: the browser's own dialogs.
export function confirm(title: string, message: string, _yes: string, _destructive = true, _no = 'Cancel'): Promise<boolean> {
  return Promise.resolve(window.confirm(`${title}\n\n${message}`));
}

export function notify(title: string, message: string) {
  window.alert(`${title}\n\n${message}`);
}
