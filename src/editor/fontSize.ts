export const defaultFontSize = 16
export const fontSizes = Array.from({ length: 13 }, (_, index) => 13 + index)
const preference = 'folio.editor.fontSize'

export function readFontSize() {
  try {
    const value = Number(localStorage.getItem(preference))
    return fontSizes.includes(value) ? value : defaultFontSize
  } catch {
    return defaultFontSize
  }
}

export function rememberFontSize(size: number) {
  try {
    localStorage.setItem(preference, String(size))
  } catch {
    // The current window can still use the selected size with storage disabled.
  }
}

export function stepFontSize(size: number, delta: number) {
  return Math.max(fontSizes[0], Math.min(fontSizes[fontSizes.length - 1], size + delta))
}
