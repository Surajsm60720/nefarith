import { describe, expect, it } from 'vitest'
import { headerNames, headerNamesProblem, phoneAddressProblem } from './mcpForm'

describe('MCP server form', () => {
  it('takes header names one per line', () => {
    expect(headerNames(' Authorization \n\nX-Api-Key\n')).toEqual(['Authorization', 'X-Api-Key'])
    expect(headerNamesProblem(['Authorization', 'X-Api-Key'])).toBeNull()
  })

  it('refuses a pasted value, so a secret never leaves the phone', () => {
    expect(headerNamesProblem(['Authorization: Bearer abc'])).toMatch(/Just the header name/)
    expect(headerNamesProblem(['Bearer abc'])).toMatch(/Just the header name/)
    expect(headerNamesProblem(['X-Key\tabc'])).toMatch(/Just the header name/)
  })

  it('only https addresses on another machine', () => {
    expect(phoneAddressProblem('https://mcp.example.com/mcp')).toBeNull()
    expect(phoneAddressProblem('http://mcp.example.com')).toMatch(/https/)
    expect(phoneAddressProblem('https://localhost:3000')).toMatch(/Mac app/)
    expect(phoneAddressProblem('https://127.0.0.1')).toMatch(/Mac app/)
    expect(phoneAddressProblem('https://[::1]/mcp')).toMatch(/Mac app/)
    expect(phoneAddressProblem('')).toMatch(/Type/)
  })
})
