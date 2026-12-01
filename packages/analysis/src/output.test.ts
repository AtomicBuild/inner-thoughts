import { describe, expect, it } from 'vitest';
import { OutputError, readJournal, readObservations } from './output.js';

describe('model output checks', () => {
  it('drops malformed observations and fills optional fields', () => {
    const { output, dropped } = readObservations({
      observations: [
        { category: 'tool_error', description: 'Tests failed', evidence: ['e1', 7], confidence: 'high', suspected_root_cause: 'weather' },
        { category: 'tool_error' }, // no description
        'not an object',
      ],
    });
    expect(dropped).toBe(2);
    expect(output.observations).toEqual([
      { _reasoning: '', category: 'tool_error', description: 'Tests failed', evidence: ['e1'], confidence: 0.5, suspected_root_cause: null },
    ]);
  });

  it('stops when the observations list is missing', () => {
    expect(() => readObservations({ result: 'sorry' })).toThrow(OutputError);
    expect(() => readObservations(null)).toThrow(/"observations" must be a list/);
  });

  it('stops when the journal has no task or learning, instead of storing NULLs', () => {
    expect(() => readJournal({ task: 'Fix tests' })).toThrow(/"learning" must be text/);
    expect(() => readJournal({ learning: 'L', task: 3 })).toThrow(/"task" must be text/);
    expect(() => readJournal('text')).toThrow(OutputError);
  });

  it('keeps the well-formed parts of a journal', () => {
    expect(readJournal({
      task: 'Fix tests', learning: 'L', suggested_action: '',
      successes: 'none', friction: [{ text: 'Slow CI', evidence: ['e2'] }, { evidence: [] }],
      recommendations: [{ proposed_action: 'Cache deps', asset_type: 'project_rule' }, { asset_type: 'skill' }],
    })).toEqual({
      task: 'Fix tests', learning: 'L', suggested_action: null,
      successes: [], friction: [{ text: 'Slow CI', evidence: ['e2'] }], improvements: [],
      recommendations: [{ proposed_action: 'Cache deps', asset_type: 'project_rule' }],
    });
  });
});
