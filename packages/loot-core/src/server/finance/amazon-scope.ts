import { aqlQuery } from '#server/aql';
import type { AmazonReviewScope } from '#shared/amazon-notes';
import { q } from '#shared/query';
import type { ObjectExpression } from '#shared/query';

const idFields = new Set([
  'id',
  'account',
  'payee',
  'category',
  'category.group',
  'account.account_group_id',
  'transfer_id',
  'payee.transfer_acct',
]);
const booleanFields = new Set([
  'account.offbudget',
  'account.closed',
  'payee.transfer_acct.offbudget',
  'cleared',
  'reconciled',
  'is_parent',
]);
const textFields = new Set([
  'notes',
  'imported_payee',
  'payee.name',
  'payee.transfer_acct.name',
  'category.name',
  'account.name',
  'category.group.name',
  'account.account_group_id.name',
]);
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const comparisonOps = new Set(['$eq', '$ne', '$lt', '$lte', '$gt', '$gte']);

function isWholeUnitAbsoluteTransform(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const outer = Object.entries(value);
  if (outer.length !== 1 || outer[0][0] !== '$abs') return false;
  const inner = outer[0][1];
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return false;
  const entries = Object.entries(inner);
  if (entries.length !== 1 || entries[0][0] !== '$idiv') return false;
  const args = entries[0][1];
  return (
    Array.isArray(args) &&
    args.length === 2 &&
    args[0] === '$' &&
    args[1] === 100
  );
}

function validFilters(filters: readonly ObjectExpression[]) {
  let count = 0;
  function expression(value: unknown, depth: number): boolean {
    if (
      ++count > 1000 ||
      depth > 12 ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !Object.keys(value).length
    ) {
      return false;
    }
    return Object.entries(value).every(([field, condition]) => {
      if (field === '$and' || field === '$or') {
        return Array.isArray(condition)
          ? Array.from(condition).every(item => expression(item, depth + 1))
          : expression(condition, depth + 1);
      }
      const kind = idFields.has(field)
        ? 'id'
        : booleanFields.has(field)
          ? 'boolean'
          : textFields.has(field)
            ? 'text'
            : field === 'date'
              ? 'date'
              : field === 'amount'
                ? 'amount'
                : '';
      if (!kind) return false;
      function operand(input: unknown, op: string): boolean {
        if (input === null) return op === '$eq' || op === '$ne';
        if (kind === 'boolean') {
          return typeof input === 'boolean' && (op === '$eq' || op === '$ne');
        }
        if (kind === 'amount') {
          return (
            typeof input === 'number' &&
            Number.isSafeInteger(input) &&
            comparisonOps.has(op)
          );
        }
        if (
          typeof input !== 'string' ||
          input.length > 2000 ||
          input.startsWith('$') ||
          input.startsWith(':')
        ) {
          return false;
        }
        if (kind === 'id') {
          return idPattern.test(input) && (op === '$eq' || op === '$ne');
        }
        if (kind === 'date') {
          return /^\d{4}-\d{2}-\d{2}$/.test(input) && comparisonOps.has(op);
        }
        return (
          comparisonOps.has(op) ||
          op === '$like' ||
          op === '$notlike' ||
          op === '$regexp' ||
          op === '$notregexp'
        );
      }
      function rule(input: unknown): boolean {
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          return operand(input, '$eq');
        }
        const entries = Object.entries(input);
        if (
          entries.filter(([op]) => op !== '$transform').length !== 1 ||
          entries.length > 2
        ) {
          return false;
        }
        return entries.every(([op, val]) => {
          if (op === '$transform') {
            if (val === undefined) return true;
            if (kind === 'text') return val === '$lower';
            if (kind !== 'amount') return false;
            return (
              val === '$abs' ||
              val === '$neg' ||
              isWholeUnitAbsoluteTransform(val)
            );
          }
          if (op === '$oneof' && kind === 'id') {
            return (
              Array.isArray(val) &&
              val.length <= 1000 &&
              (count += val.length) <= 1000 &&
              Array.from(val).every(
                item => typeof item === 'string' && idPattern.test(item),
              )
            );
          }
          return operand(val, op);
        });
      }
      return Array.isArray(condition)
        ? condition.length > 0 &&
            (count += condition.length) <= 1000 &&
            Array.from(condition).every(
              item =>
                Boolean(item) &&
                typeof item === 'object' &&
                !Array.isArray(item) &&
                rule(item),
            )
        : rule(condition);
    });
  }
  return (
    filters.length <= 100 &&
    Array.from(filters).every(filter => expression(filter, 0))
  );
}

function accountFilter(accountId: string | null): ObjectExpression | null {
  if (!accountId) return null;
  if (accountId === 'onbudget' || accountId === 'offbudget') {
    return {
      $and: [
        { 'account.offbudget': accountId === 'offbudget' },
        { 'account.closed': false },
      ],
    };
  }
  if (accountId === 'closed') return { 'account.closed': true };
  if (accountId === 'uncategorized') {
    return {
      'account.offbudget': false,
      category: null,
      is_parent: false,
      $or: [
        { 'payee.transfer_acct.offbudget': true, 'payee.transfer_acct': null },
      ],
    };
  }
  return { account: accountId };
}

export async function amazonScopeContainsSelections(
  scope: AmazonReviewScope,
  ids: readonly string[],
) {
  if (
    !scope ||
    typeof scope !== 'object' ||
    typeof scope.showReconciled !== 'boolean' ||
    !(
      scope.accountId === null ||
      (typeof scope.accountId === 'string' && idPattern.test(scope.accountId))
    )
  ) {
    return 'unsupported' as const;
  }
  let query = q('transactions').options({
    splits: scope.mode === 'checked' ? 'none' : 'grouped',
  });
  const account = accountFilter(scope.accountId);
  if (account) query = query.filter(account);
  if (!scope.showReconciled) {
    query = query.filter({ reconciled: { $eq: false } });
  }
  if (scope.mode === 'checked') {
    if (
      !Array.isArray(scope.checkedIds) ||
      scope.checkedIds.length > 10000 ||
      Array.from(scope.checkedIds).some(
        id => typeof id !== 'string' || !idPattern.test(id),
      )
    ) {
      return 'unsupported' as const;
    }
    const checked = new Set(scope.checkedIds);
    if (ids.some(id => !checked.has(id))) return 'stale' as const;
  } else if (scope.mode === 'register') {
    if (!Array.isArray(scope.filters) || !validFilters(scope.filters)) {
      return 'unsupported' as const;
    }
    for (const filter of scope.filters) query = query.filter(filter);
  } else {
    return 'unsupported' as const;
  }
  try {
    const { data } = await aqlQuery(query.select('id'));
    const inScope = new Set(data.map((row: { id: string }) => row.id));
    return ids.every(id => inScope.has(id))
      ? ('valid' as const)
      : ('stale' as const);
  } catch {
    return 'unsupported' as const;
  }
}
