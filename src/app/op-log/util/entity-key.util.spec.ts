import { toEntityKey } from './entity-key.util';

describe('entity-key utility', () => {
  describe('toEntityKey', () => {
    it('should create a key from TASK type and id', () => {
      const key = toEntityKey('TASK', 'task-123');
      expect(key).toBe('TASK:task-123');
    });

    it('should create a key from PROJECT type and id', () => {
      const key = toEntityKey('PROJECT', 'project-abc');
      expect(key).toBe('PROJECT:project-abc');
    });

    it('should create a key from TAG type and id', () => {
      const key = toEntityKey('TAG', 'tag-xyz');
      expect(key).toBe('TAG:tag-xyz');
    });

    it('should handle empty entity id', () => {
      const key = toEntityKey('TASK', '');
      expect(key).toBe('TASK:');
    });

    it('should handle entity id with special characters', () => {
      const key = toEntityKey('TASK', 'task:with:colons');
      expect(key).toBe('TASK:task:with:colons');
    });

    it('should handle UUID-style entity ids', () => {
      const key = toEntityKey('TASK', '550e8400-e29b-41d4-a716-446655440000');
      expect(key).toBe('TASK:550e8400-e29b-41d4-a716-446655440000');
    });
  });
});
