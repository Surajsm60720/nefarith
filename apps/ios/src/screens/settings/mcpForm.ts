/** Checks for the MCP server form on the phone (AddConnectorScreen), kept apart so they can be tested. */

/**
 * Why the phone can't save this address for an MCP server, or null. The hub checks the same
 * (`phoneServerProblem`): https, on another machine. Servers that run a command stay on the Mac.
 */
export function phoneAddressProblem(raw: string): string | null {
  const text = raw.trim()
  if (!text) return 'Type the server’s address.'
  if (!/^https:\/\//i.test(text)) return 'The address must start with https://.'
  const host = text.replace(/^https:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return 'Type the server’s address.'
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || /^127\./.test(host)) return 'A server on the Mac itself is added in the Mac app.'
  return null
}

/** The header names typed, one per line. */
export function headerNames(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * Only names leave the phone. A line with a colon or a space looks like a pasted value
 * ("Authorization: Bearer …"), so it is refused here, before anything is sent.
 */
export function headerNamesProblem(names: string[]): string | null {
  return names.some((name) => /[:\s]/.test(name)) ? 'Just the header name, like Authorization. Add its value on your Mac.' : null
}
