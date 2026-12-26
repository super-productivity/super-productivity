/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { TestBed } from '@angular/core/testing';
import { ValidateStateService } from '../../../validation/validate-state.service';
import { createRandom } from './days-script';
import { EngineName, withSimDate } from './days-engine';
import { ACTS, makeWorld } from './pairs-acts';
import { act, PairResult, Side, syncAs, world } from './pairs-engine';
import { differences, Facts, factsOf, judge, Step } from './pairs-view';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/**
 * A test for the field sync trial. Several days with a dozen or so random actions on
 * a few things, by two devices, one of them without a network for a while. The pair test
 * shows what two changes do to each other, this one what a whole row of them does.
 */
const M = 60_000;
const H = 60 * M;
const DAY = 24 * H;

interface MixStep {
  t: number;
  d: 'A' | 'B';
  act?: string;
}

export const makeMix = (seed: number): MixStep[] => {
  const random = createRandom(seed * 7919);
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
  const names = Object.keys(ACTS);
  // Most actions are about one or two things, or hardly any would meet.
  const things = names.flatMap((n) => ACTS[n].on);
  const focus = [pick(things), pick(things)];
  const near = names.filter((n) => ACTS[n].on.some((x) => focus.includes(x)));
  const nActs = 10 + Math.floor(random() * 7);
  const goneFrom = Math.floor(random() * (nActs - 4));
  const goneTo = goneFrom + 3 + Math.floor(random() * 6);
  const steps: MixStep[] = [];
  const used = new Set<string>();
  let t = 9 * H;
  for (let i = 0; i < nActs; i++) {
    t += random() < 0.75 ? (1 + random() * 50) * M : (6 + random() * 18) * H;
    // Nobody works at night.
    const hour = (t % DAY) / H;
    if (hour < 7) t += (7 - hour) * H;
    const d = random() < 0.5 ? 'A' : 'B';
    const picked = pick(random() < 0.75 ? near : names);
    if (used.has(d + picked)) continue;
    used.add(d + picked);
    steps.push({ t: Math.round(t), d, act: picked });
    const isGone = d === 'B' && i >= goneFrom && i < goneTo;
    if (!isGone && random() < 0.6) steps.push({ t: Math.round(t + 20_000), d });
    // The other one is open now and then.
    const other = d === 'A' ? 'B' : 'A';
    const isOtherGone = other === 'B' && i >= goneFrom && i < goneTo;
    if (!isOtherGone && random() < 0.35)
      steps.push({ t: Math.round(t + 40_000), d: other });
  }
  return steps;
};

const play = async (
  engineName: string,
  steps: MixStep[],
): Promise<{
  base: Facts;
  ends: Facts[];
  done: Step[];
  isValid: boolean;
  problems: string[];
  events: string[];
}> => {
  const engine = engineName as EngineName;
  const isOne = engine === 'ideal';
  const side: Side = await world(engine);
  const { harness, player, dayStart, cells } = side;
  const dayOf = (t: number): number => Math.max(0, Math.floor(t / DAY));
  const dayOn = new Map<string, number>();
  /** The device turns to the new day before it does anything else. */
  const turn = async (device: FuzzDevice, t: number): Promise<void> => {
    player.day = dayOf(t);
    side.today = player.dayStr(0);
    if (dayOn.get(device.name) === player.day) return;
    dayOn.set(device.name, player.day);
    await player.as(device, () => player.newDay());
  };
  const view = async (device: FuzzDevice): Promise<Facts> =>
    factsOf(await harness.syncedState(device), side.today);
  harness.setTime(dayStart + 8 * H, 0);
  harness.setPristineToday(side.today);
  const devices = new Map<string, FuzzDevice>();
  const A = await harness.addDevice('A');
  devices.set('A', A);
  await turn(A, 8 * H);
  await act(side, A, 'a', makeWorld);
  if (!isOne) {
    const B = await harness.addDevice('B');
    devices.set('B', B);
    await turn(B, 8 * H);
    for (const d of [A, B, A, B]) await syncAs(side, d);
  }
  const base = await view(A);
  harness.events.length = 0;
  const done: Step[] = [];
  for (const step of steps) {
    const device = devices.get(isOne ? 'A' : step.d)!;
    if (!step.act && isOne) continue;
    harness.setTime(dayStart + step.t, 0);
    await turn(device, step.t);
    if (!step.act) {
      await syncAs(side, device);
      continue;
    }
    const before = await view(device);
    const isIdle = await act(
      side,
      device,
      step.d === 'A' ? 'a' : 'b',
      ACTS[step.act].run,
    );
    if (!isIdle)
      done.push({
        who: step.d,
        name: step.act,
        before,
        after: await view(device),
        touched: side.touched,
        typed: side.typed,
      });
  }
  const end = steps[steps.length - 1].t + 10 * M;
  harness.setTime(dayStart + end, 0);
  for (const device of devices.values()) await turn(device, end);
  if (!isOne) {
    const both = [...devices.values()];
    for (const d of [...both, ...both, ...both]) await syncAs(side, d);
    const F = await harness.addDevice('F');
    devices.set('F', F);
    await turn(F, end);
    await syncAs(side, F);
  }
  const ends: Facts[] = [];
  const problems: string[] = [];
  let isValid = true;
  for (const device of devices.values()) {
    const state = await harness.syncedState(device);
    ends.push(factsOf(state, side.today));
    const validation = await player.as(device, () =>
      TestBed.inject(ValidateStateService).validateState(
        state as unknown as Record<string, unknown>,
      ),
    );
    if (!validation.isValid) {
      isValid = false;
      problems.push(
        `${device.name}: ${(validation.typiaErrors ?? [])
          .slice(0, 3)
          .map((e) => {
            const { path, expected } = e as { path: string; expected: string };
            return `${path} ${expected}`;
          })
          .join('; ')} ${validation.crossModelError ?? ''}`.slice(0, 300),
      );
    }
  }
  if (cells) {
    for (const [name, n] of Object.entries(cells.stats))
      if (name.startsWith('jump')) problems.push(`${name} x${n}`);
  }
  return {
    base,
    ends,
    done,
    isValid,
    problems,
    events: harness.events.map((e) => `${e.device} ${e.kind}: ${e.detail.slice(0, 160)}`),
  };
};

export const runMix = (
  engines: string[],
  seed: number,
  setDefect: (defect?: string) => void,
): Promise<PairResult[]> =>
  withSimDate(async () => {
    const steps = makeMix(seed);
    const one = await play('ideal', steps);
    await SyncFuzzHarness.dispose();
    const out: PairResult[] = [];
    for (const name of engines) {
      const [engine, defect] = name.split('!');
      const started = performance.now();
      const result: PairResult = {
        e: name,
        pair: ['mix', String(seed)],
        sent: 'first',
        findings: [],
        split: [],
        events: [],
        isValid: true,
        problems: [],
        ms: 0,
      };
      setDefect(defect);
      try {
        const r = await play(engine, steps);
        const [first, ...others] = r.ends;
        const findings = judge(first, r.base, r.done, one.ends[0]);
        Object.assign(result, {
          findings,
          split: [...new Set(others.flatMap((x) => differences(first, x)))].slice(0, 12),
          events: r.events.slice(0, 6),
          isValid: r.isValid,
          problems: r.problems.slice(0, 8),
          steps: steps.map((s) => `${(s.t / H).toFixed(1)} ${s.d} ${s.act ?? 'sync'}`),
        });
      } catch (e) {
        result.findings = [['error', String((e as Error)?.stack ?? e).slice(0, 500)]];
      }
      setDefect(undefined);
      result.ms = Math.round(performance.now() - started);
      out.push(result);
      await SyncFuzzHarness.dispose();
    }
    return out;
  });
