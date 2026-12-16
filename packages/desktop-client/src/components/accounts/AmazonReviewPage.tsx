import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { styles } from '@actual-app/components/styles';
import { theme } from '@actual-app/components/theme';
import { View } from '@actual-app/components/view';
import type { Query } from '@actual-app/core/shared/query';

import { useNavigate } from '#hooks/useNavigate';
import { useSelectedItems } from '#hooks/useSelected';
import { aqlQuery } from '#queries/aqlQuery';

export function AmazonReviewPage({
  accountName,
  query,
  showReconciled,
}: {
  accountName: string;
  query: Query | undefined;
  showReconciled: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const selected = useSelectedItems().size;
  const [total, setTotal] = useState<number | 'error'>();

  useEffect(() => {
    if (selected || !query) return;
    let active = true;
    const scope = showReconciled
      ? query
      : query.filter({ reconciled: { $eq: false } });
    void aqlQuery(scope.calculate({ $count: '*' })).then(
      ({ data }) => {
        if (active) setTotal(data);
      },
      () => {
        if (active) setTotal('error');
      },
    );
    return () => {
      active = false;
    };
  }, [query, selected, showReconciled]);

  return (
    <View style={styles.page}>
      <View
        style={{ ...styles.pageContent, alignItems: 'flex-start', gap: 16 }}
      >
        <Button variant="bare" onPress={() => navigate(-1)}>
          <Trans>Back to Accounts</Trans>
        </Button>
        <h1 style={{ margin: 0 }}>
          <Trans>Amazon Review</Trans>
        </h1>
        <output>
          {selected
            ? t('{{accountName}} · Selected transactions: {{count}}', {
                count: selected,
                accountName,
              })
            : total === 'error'
              ? t(
                  'Could not count transactions. Return to Accounts and try again.',
                )
              : total == null
                ? t('Counting transactions…')
                : t('{{accountName}} · Transactions in scope: {{count}}', {
                    count: total,
                    accountName,
                  })}
        </output>
        {/* TODO(FIN-133): Delete this placeholder when ZIP intake is connected. */}
        <View
          style={{
            border: '1px dashed ' + theme.tableBorder,
            borderRadius: 8,
            padding: 28,
            width: '100%',
          }}
        >
          <Trans>Amazon ZIP upload and matching are not available yet.</Trans>
        </View>
      </View>
    </View>
  );
}
