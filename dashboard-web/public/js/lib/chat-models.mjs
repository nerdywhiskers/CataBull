// The empty value intentionally delegates to the CLI's configured default.
export function validModel(id) {
  return typeof id === 'string' && (id === '' ||
    (/^[A-Za-z0-9][A-Za-z0-9_.:@+/-]{0,199}$/.test(id) && !id.includes('..')));
}
