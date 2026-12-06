import { describe, expect, it } from 'vitest';
import { isolate } from './bidi.ts';

const shape = (s: string) =>
  isolate(s)?.map((p) => {
    if (typeof p === 'string') return p;
    const props = p.props as unknown as { children: string; dir: string };
    return { bdi: props.children, dir: props.dir };
  });

describe('Latin and digit runs in Arabic text (1.0.1)', () => {
  it('a date after an Arabic word keeps its order', () => {
    expect(shape('صدر من 2020-01')).toEqual(['صدر من ', { bdi: '2020-01', dir: 'ltr' }]);
  });

  it('a size, a version and a model name are each one run', () => {
    expect(shape('الذاكرة 16 GB تكفي')).toEqual(['الذاكرة ', { bdi: '16 GB', dir: 'ltr' }, ' تكفي']);
    expect(shape('الإصدار 1.0.1 ·')).toEqual(['الإصدار ', { bdi: '1.0.1', dir: 'ltr' }, ' ·']);
    expect(shape('مطلوبة (VT-x / AMD-V)')).toEqual(['مطلوبة ', { bdi: '(VT-x / AMD-V)', dir: 'ltr' }]);
  });

  it('a whole value with a number and a unit is isolated', () => {
    expect(shape('16 GB')).toEqual([{ bdi: '16 GB', dir: 'ltr' }]);
    expect(shape('Core i7-1360P')).toEqual([{ bdi: 'Core i7-1360P', dir: 'ltr' }]);
  });

  it('text that needs no isolation comes back unchanged', () => {
    expect(isolate('لا')).toBeNull();
    expect(isolate('NVMe')).toBeNull();
    expect(isolate('42')).toBeNull();
    expect(isolate('')).toBeNull();
  });
});
