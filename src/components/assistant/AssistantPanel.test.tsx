// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/ai/gateway', () => ({
  getAiProviderStatus: vi.fn(),
  sendAiRequest: vi.fn(),
}))

import { AssistantPanel } from './AssistantPanel'
import { getAiProviderStatus, sendAiRequest } from '../../lib/ai/gateway'

const mockedStatus = vi.mocked(getAiProviderStatus)
const mockedSend = vi.mocked(sendAiRequest)

beforeEach(() => {
  localStorage.clear()
  mockedStatus.mockReset()
  mockedSend.mockReset()
})

afterEach(() => {
  cleanup()
})

async function askQuestion(text: string) {
  const input = screen.getByLabelText('Ask the assistant')
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(screen.getByLabelText('Send message'))
}

describe('AssistantPanel — gateway integration', () => {
  it('renders a gateway reply labelled as Gemini when configured', async () => {
    mockedStatus.mockResolvedValue({ configured: true, provider: 'gemini', detail: 'AI provider connected: gemini.', reachable: true })
    mockedSend.mockResolvedValue({ ok: true, provider: 'gemini', model: 'gemini-1.5-flash', text: 'Gemini explains secret scanning.' })
    render(<AssistantPanel />)
    await screen.findByText('AI provider connected')
    await askQuestion('How do I run a secret scan?')
    expect(await screen.findByText('Gemini explains secret scanning.')).toBeTruthy()
    expect(await screen.findByText('Gemini')).toBeTruthy()
    expect(mockedSend).toHaveBeenCalledWith({ feature: 'assistant', prompt: 'How do I run a secret scan?' })
  })

  it('uses the labelled knowledge base without calling the gateway when unconfigured', async () => {
    mockedStatus.mockResolvedValue({ configured: false, provider: 'none', detail: 'No AI provider is configured yet.', reachable: true })
    render(<AssistantPanel />)
    await screen.findByText('Deterministic assistant — no AI provider configured yet')
    await askQuestion('How do I run a secret scan?')
    expect(await screen.findByText(/Secret Scanner/)).toBeTruthy()
    expect(await screen.findByText('Built-in knowledge base')).toBeTruthy()
    expect(mockedSend).not.toHaveBeenCalled()
  })

  it('retries the gateway on send after a failed probe and announces provider failures', async () => {
    mockedStatus.mockResolvedValue({ configured: false, provider: 'none', detail: 'status unavailable', reachable: false })
    mockedSend.mockResolvedValue({ ok: false, code: 'unavailable', error: 'The AI provider is currently unavailable.' })
    render(<AssistantPanel />)
    await askQuestion('What does critical mean?')
    expect(await screen.findByText(/Built-in knowledge base/)).toBeTruthy()
    expect(mockedSend).toHaveBeenCalledWith({ feature: 'assistant', prompt: 'What does critical mean?' })
    expect(await screen.findByText(/currently unavailable/)).toBeTruthy()
  })

  it('drops to the labelled knowledge base when the gateway reports not_configured on send', async () => {
    mockedStatus.mockResolvedValue({ configured: true, provider: 'gemini', detail: 'AI provider connected: gemini.', reachable: true })
    mockedSend.mockResolvedValue({ ok: false, code: 'not_configured', error: 'No AI provider is configured yet.' })
    render(<AssistantPanel />)
    await screen.findByText('AI provider connected')
    await askQuestion('How do I run a secret scan?')
    expect(await screen.findByText(/Secret Scanner/)).toBeTruthy()
    expect(await screen.findByText('Built-in knowledge base')).toBeTruthy()
    expect(await screen.findByText('Deterministic assistant — no AI provider configured yet')).toBeTruthy()
  })

  it('announces rate limiting instead of silently substituting a fallback', async () => {
    mockedStatus.mockResolvedValue({ configured: true, provider: 'gemini', detail: 'AI provider connected: gemini.', reachable: true })
    mockedSend.mockResolvedValue({ ok: false, code: 'rate_limited', error: 'Too many AI requests.' })
    render(<AssistantPanel />)
    await screen.findByText('AI provider connected')
    await askQuestion('How do I run a secret scan?')
    expect(await screen.findByText(/Secret Scanner/)).toBeTruthy()
    expect(await screen.findByText(/Rate limit reached/)).toBeTruthy()
  })
})
