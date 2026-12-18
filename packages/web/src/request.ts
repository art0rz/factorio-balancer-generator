import { ALIGNMENTS, type Align, endsWidth, type Guarantee, MINIMIZE, type Minimize, TIERS, type Tier } from '@factorio-balancer/core';

/** What the form asks for. It is also kept in the address, so a link reproduces the form. */
export interface Request {
  inputs: number;
  outputs: number;
  tier: Tier;
  guarantee: Guarantee;
  evenInputs: boolean;
  minimize: Minimize;
  align: Align;
  seconds: number;
  /** Null means no limit. */
  width: number | null;
  length: number | null;
  /** Belts per group on a main bus, or null for all side by side. */
  groups: number | null;
  gap: number;
}

export const DEFAULT_REQUEST: Request = {
  inputs: 4,
  outputs: 4,
  tier: 'yellow',
  guarantee: 'balanced',
  evenInputs: false,
  minimize: 'area',
  align: 'none',
  seconds: 30,
  width: null,
  length: null,
  groups: null,
  gap: 2,
};
export const SEARCH_TIMES = [5, 30, 60, 300];

const wholeNumber = (text: string | null) => (text !== null && /^[1-9]\d*$/.test(text.trim()) ? Number(text) : null);

/** Reads an address. Anything missing or wrong becomes the default. */
export function parseRequest(query: string): Request {
  const params = new URLSearchParams(query);
  const tier = params.get('tier');
  const seconds = wholeNumber(params.get('seconds'));
  return {
    inputs: wholeNumber(params.get('in')) ?? DEFAULT_REQUEST.inputs,
    outputs: wholeNumber(params.get('out')) ?? DEFAULT_REQUEST.outputs,
    tier: tier !== null && Object.hasOwn(TIERS, tier) ? (tier as Tier) : DEFAULT_REQUEST.tier,
    guarantee: params.has('unlimited') ? 'throughput-unlimited' : params.has('limited') ? 'even-outputs' : 'balanced',
    evenInputs: params.has('even'),
    minimize: MINIMIZE.find((what) => what === params.get('min')) ?? DEFAULT_REQUEST.minimize,
    align: ALIGNMENTS.find((where) => where === params.get('align')) ?? DEFAULT_REQUEST.align,
    seconds: seconds !== null && SEARCH_TIMES.includes(seconds) ? seconds : DEFAULT_REQUEST.seconds,
    width: wholeNumber(params.get('width')),
    length: wholeNumber(params.get('length')),
    groups: wholeNumber(params.get('groups')),
    gap: wholeNumber(params.get('gap')) ?? DEFAULT_REQUEST.gap,
  };
}

export function formatRequest(request: Request): string {
  const params = new URLSearchParams({ in: String(request.inputs), out: String(request.outputs) });
  if (request.tier !== DEFAULT_REQUEST.tier) params.set('tier', request.tier);
  if (request.guarantee === 'throughput-unlimited') params.set('unlimited', '');
  if (request.guarantee === 'even-outputs') params.set('limited', '');
  if (request.evenInputs) params.set('even', '');
  if (request.minimize !== DEFAULT_REQUEST.minimize) params.set('min', request.minimize);
  if (request.align !== DEFAULT_REQUEST.align) params.set('align', request.align);
  if (request.seconds !== DEFAULT_REQUEST.seconds) params.set('seconds', String(request.seconds));
  if (request.width !== null) params.set('width', String(request.width));
  if (request.length !== null) params.set('length', String(request.length));
  if (request.groups !== null) params.set('groups', String(request.groups));
  if (request.gap !== DEFAULT_REQUEST.gap) params.set('gap', String(request.gap));
  return `?${params}`;
}

export interface Problem {
  field: 'inputs' | 'outputs' | 'width' | 'length' | 'groups' | 'gap';
  message: string;
}

/** Reads the form's text fields, or says what is wrong with them. */
export function readNumbers(text: Record<Problem['field'], string>): Pick<Request, Problem['field']> | Problem {
  const inputs = wholeNumber(text.inputs);
  const outputs = wholeNumber(text.outputs);
  const width = wholeNumber(text.width);
  const length = wholeNumber(text.length);
  if (inputs === null) return { field: 'inputs', message: 'Enter how many belts go in: 1 or more.' };
  if (outputs === null) return { field: 'outputs', message: 'Enter how many belts come out: 1 or more.' };
  if (inputs === 1 && outputs === 1) return { field: 'outputs', message: 'One belt to one belt needs no balancer.' };
  if (width === null && text.width.trim() !== '') return { field: 'width', message: 'Enter a width of 1 or more, or leave it empty.' };
  if (length === null && text.length.trim() !== '') return { field: 'length', message: 'Enter a length of 1 or more, or leave it empty.' };
  const groups = wholeNumber(text.groups);
  const gap = text.gap.trim() === '' ? DEFAULT_REQUEST.gap : wholeNumber(text.gap);
  if (groups === null && text.groups.trim() !== '')
    return { field: 'groups', message: 'Enter how many belts go in a group: 1 or more, or leave it empty.' };
  if (gap === null) return { field: 'gap', message: 'Enter the free tiles between groups: 1 or more.' };
  const widest = endsWidth(inputs, outputs, groups === null ? null : { size: groups, gap });
  if (width !== null && width < widest) return { field: 'width', message: `The belts need a width of at least ${widest}.` };
  return { inputs, outputs, width, length, groups, gap };
}
