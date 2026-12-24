interface MappingLike {
  taskField: string;
  issueField: string;
  isPullOnly?: boolean;
  isDirectEditPush?: boolean;
}

/** Whether the user can turn on pushing for this field. */
export const isPushableMapping = (mapping: MappingLike): boolean =>
  !mapping.isPullOnly || !!mapping.isDirectEditPush;

/**
 * The mapping whose sync direction applies to `mapping`. Pull-only mappings
 * reading one issue field (a date filling either the day or the time) fill
 * their task fields together, so the first of them decides for all: one
 * pulling while the other doesn't would leave both a day and a time set.
 */
export const getSyncDirectionMapping = <T extends MappingLike>(
  mapping: T,
  mappings: readonly T[],
): T =>
  (mapping.isPullOnly &&
    mappings.find((m) => m.isPullOnly && m.issueField === mapping.issueField)) ||
  mapping;
