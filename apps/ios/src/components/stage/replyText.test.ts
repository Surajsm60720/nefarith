import { describe, expect, it } from 'vitest'
import { pairLines, sentences, statusLabel, statusWords, stepMarks } from './replyText'

describe('sentences', () => {
  it('splits Japanese after 。！？ and keeps closing quotes', () => {
    expect(sentences('今日は忙しかったね。ゆっくり休んで！「おやすみ」って言って。')).toEqual(['今日は忙しかったね。', 'ゆっくり休んで！', '「おやすみ」って言って。'])
  })
  it('splits English after . ! ? but not inside numbers', () => {
    expect(sentences('Friday’s free from 6. I’ll remind you at 3.5 hours before! Okay?')).toEqual(['Friday’s free from 6.', 'I’ll remind you at 3.5 hours before!', 'Okay?'])
  })
  it('keeps text with no mark as one line', () => {
    expect(sentences('Tea’s ready')).toEqual(['Tea’s ready'])
    expect(sentences('  ')).toEqual([])
  })
})

describe('pairLines', () => {
  it('pairs sentence by sentence when the counts match', () => {
    expect(pairLines('ゆっくりお風呂に入って。早めに寝ること。', 'Have a long bath. Get to bed early.')).toEqual([
      { line: 'ゆっくりお風呂に入って。', gloss: 'Have a long bath.' },
      { line: '早めに寝ること。', gloss: 'Get to bed early.' },
    ])
  })
  it('pairs the spoken pieces when the sentences don’t match but the pieces do', () => {
    const reply = 'おつかれさま。今日は本当に疲れたんだね。 まずは、ごはんを軽くでいいから食べて、水を飲んで。 何か考える必要はないから、今夜はゆっくりしよう。'
    const gloss = "Good work today. You must have been really tired.\n\nFirst, eat something light, and drink some water.\n\nYou don't have to think about anything. Let's take it easy tonight."
    expect(pairLines(reply, gloss)).toEqual([
      { line: 'おつかれさま。今日は本当に疲れたんだね。', gloss: 'Good work today. You must have been really tired.' },
      { line: 'まずは、ごはんを軽くでいいから食べて、水を飲んで。', gloss: 'First, eat something light, and drink some water.' },
      { line: '何か考える必要はないから、今夜はゆっくりしよう。', gloss: "You don't have to think about anything. Let's take it easy tonight." },
    ])
  })
  it('keeps spaces inside a Japanese line', () => {
    expect(pairLines('LifeOS の予定を見たよ。 明日は空いてる。', 'I checked LifeOS.\nTomorrow is free.')).toEqual([
      { line: 'LifeOS の予定を見たよ。', gloss: 'I checked LifeOS.' },
      { line: '明日は空いてる。', gloss: 'Tomorrow is free.' },
    ])
  })
  it('puts the whole English under the whole reply when they don’t match', () => {
    expect(pairLines('ゆっくりお風呂に入って。早めに寝ること。', 'Have a long bath and get to bed early.')).toEqual([
      { line: 'ゆっくりお風呂に入って。早めに寝ること。', gloss: 'Have a long bath and get to bed early.' },
    ])
  })
})

describe('status', () => {
  it('drops the ellipsis, the pill draws dots', () => {
    expect(statusWords('Checking your calendar…')).toBe('Checking your calendar')
    expect(statusWords('Thinking...')).toBe('Thinking')
  })
  it('uses Japanese when she answers in Japanese', () => {
    expect(statusLabel({ label: 'Thinking…', labelJa: '考えてる…' }, true)).toBe('考えてる')
    expect(statusLabel({ label: 'Thinking…', labelJa: null }, true)).toBe('Thinking')
    expect(statusLabel({ label: 'Writing it down…', labelJa: 'メモしてる…' }, false)).toBe('Writing it down')
  })
  it('shows steps only when there is more than one', () => {
    expect(stepMarks(1, null)).toEqual([])
    expect(stepMarks(2, 3)).toEqual(['done', 'now', 'next'])
    expect(stepMarks(3, null)).toEqual(['done', 'done', 'now'])
  })
})
