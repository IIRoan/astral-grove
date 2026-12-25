import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { View } from 'react-native';
import {
  BreakdownSection,
  DashboardStat,
  DashboardStatGrid,
  SetCardGrid,
} from '@/components/collection/CollectionDashboard';
import { computeTypeStats } from '@/utils/collectionDashboardStats';
import { rarityIconFor, typeIconFor } from '@/constants/gameAssets';
import {
  CollectionImportExportStatus,
  CollectionImportExportToolbar,
} from '@/components/collection/CollectionImportExportActions';
import { SharedCollectionBanner } from '@/components/collection/SharedCollectionBanner';
import { ScreenLayout } from '@/components/shell/ScreenLayout';
import { Text } from '@/components/ui/text';
import { Button, ButtonText } from '@/components/ui/button';
import { useMobileLayout } from '@/hooks/useBreakpoint';
import { useCollection } from '@/hooks/useCollection';
import { useCollectionImportExport } from '@/hooks/useCollectionImportExport';
import { useCollectionInsights } from '@/hooks/useCollectionInsights';
import { useFiltersData } from '@/hooks/useFiltersData';
import { getSetCatalogEntry } from '@/constants/setCatalog';
import { cn } from '@/lib/utils';
import {
  catalogCardTotalFromTypes,
  computeRarityBreakdown,
  countUniqueCardNames,
  mergeSetStats,
  sumCollectionCopies,
} from '@/utils/collectionStats';

export default function CollectionScreen() {
  return (
    <ScreenLayout>
      <CollectionScreenBody />
    </ScreenLayout>
  );
}

function CollectionScreenBody() {
  const router = useRouter();
  const isMobile = useMobileLayout();

  const { data: collection = [], isLoading } = useCollection();
  const filtersQuery = useFiltersData();
  const insightsQuery = useCollectionInsights(collection);
  // Shared by the toolbar that starts a transfer and the status that reports it.
  const transfer = useCollectionImportExport();

  const totalCopies = useMemo(() => sumCollectionCopies(collection), [collection]);
  const uniqueCards = useMemo(() => countUniqueCardNames(collection), [collection]);

  const apiSets = useMemo(
    () =>
      (filtersQuery.data?.sets ?? []).map((s) => ({
        code: s.code ?? s.id,
        name: s.name,
        count: s.printCount ?? s.count,
        ...(s.foilPrintCount != null ? { foilCount: s.foilPrintCount } : {}),
      })),
    [filtersQuery.data?.sets]
  );
  const apiTypes = useMemo(
    () => filtersQuery.data?.types ?? [],
    [filtersQuery.data?.types]
  );
  const apiRarities = useMemo(
    () => filtersQuery.data?.rarities ?? [],
    [filtersQuery.data?.rarities]
  );
  const catalogCardTotal = useMemo(
    () => catalogCardTotalFromTypes(apiTypes),
    [apiTypes]
  );
  const catalogCardLabel =
    catalogCardTotal > 0
      ? catalogCardTotal.toLocaleString()
      : filtersQuery.isLoading
        ? '…'
        : '—';

  const mergedSets = useMemo(
    () => mergeSetStats(collection, apiSets, getSetCatalogEntry),
    [collection, apiSets]
  );

  const rarityStats = useMemo(
    () => computeRarityBreakdown(collection, apiRarities),
    [collection, apiRarities]
  );

  const typeStats = useMemo(
    () => computeTypeStats(collection, apiTypes),
    [collection, apiTypes]
  );

  const completion = catalogCardTotal > 0 ? (uniqueCards / catalogCardTotal) * 100 : 0;
  const estimatedValue = insightsQuery.data?.estimatedValue ?? 0;
  const valueLabel =
    insightsQuery.isLoading && collection.length > 0
      ? '…'
      : `€${estimatedValue.toFixed(2)}`;

  return (
    <View className="pb-6">
      <SharedCollectionBanner />
      <View className="mb-8 gap-2">
        <View
          className={cn('gap-3', !isMobile && 'flex-row items-start justify-between')}
        >
          <View className={cn('min-w-0', !isMobile && 'flex-1')}>
            <Text className="text-xl font-semibold tracking-tight text-foreground">
              Collection Dashboard
            </Text>
            <Text className="mt-1 font-mono text-[13px] text-muted-foreground">
              {totalCopies.toLocaleString()} cards · {valueLabel} estimated value
            </Text>
          </View>
          <CollectionImportExportToolbar transfer={transfer} disabled={isLoading} />
        </View>
        <CollectionImportExportStatus transfer={transfer} />
      </View>

      <View className="mb-8">
        <Text className="mb-4 text-sm font-medium text-muted-foreground">Sets</Text>
        <SetCardGrid
          sets={mergedSets}
          onSelectSet={(code) => {
            router.push(`/collection/${encodeURIComponent(code)}`);
          }}
        />
      </View>

      <DashboardStatGrid>
        <DashboardStat
          label="Cards Collected"
          value={uniqueCards.toLocaleString()}
          sub={
            catalogCardTotal > 0
              ? `of ${catalogCardLabel} available`
              : filtersQuery.isLoading
                ? 'loading catalog…'
                : 'catalog count unavailable'
          }
          progress={catalogCardTotal > 0 ? uniqueCards / catalogCardTotal : undefined}
        />
        <DashboardStat
          label="Total Cards"
          value={totalCopies.toLocaleString()}
          sub="including duplicates"
        />
        <DashboardStat
          label="Completion"
          value={`${completion.toFixed(2)}%`}
          sub="overall progress"
          progress={completion / 100}
        />
        <DashboardStat
          label="Estimated Value"
          value={valueLabel}
          sub="based on Cardmarket"
        />
      </DashboardStatGrid>

      <View className="mb-8 gap-4 md:flex-row">
        {apiTypes.length > 0 ? (
          <View className="flex-1">
            <BreakdownSection
              title="Cards by Type"
              stats={typeStats}
              iconFor={typeIconFor}
            />
          </View>
        ) : null}
        {apiRarities.length > 0 ? (
          <View className="flex-1">
            <BreakdownSection
              title="Cards by Rarity"
              stats={rarityStats}
              iconFor={rarityIconFor}
            />
          </View>
        ) : null}
      </View>

      {collection.length === 0 && !isLoading ? (
        <Button
          className="mb-8"
          onPress={() => {
            router.push('/(tabs)/search');
          }}
        >
          <ButtonText>Search cards</ButtonText>
        </Button>
      ) : null}
    </View>
  );
}
