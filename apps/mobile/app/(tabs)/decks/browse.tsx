import { useMemo, useState } from 'react';
import { View } from 'react-native';
import {
  DeckBrowseActiveFilterChips,
  DeckBrowseFilterSheet,
  DeckBrowseFilterTrigger,
} from '@/components/deck/DeckBrowseFilterSheet';
import { DeckBrowseDesktopFilterBar } from '@/components/deck/DeckBrowseDesktopFilterBar';
import {
  DeckBrowseSortSheet,
  DeckBrowseSortTrigger,
} from '@/components/deck/DeckBrowseSortSheet';
import { DecksListScreen } from '@/components/deck/DecksListScreen';
import {
  DEFAULT_DECK_BROWSE_SORT,
  deckBrowseFiltersActive,
  type DeckBrowseSort,
} from '@/constants/deckBrowse';
import { useDeckBrowseFilters } from '@/hooks/useDeckBrowseFilters';
import { useMobileLayout } from '@/hooks/useBreakpoint';
import { useDebounce } from '@/hooks/useDebounce';
import { useImportedDecksBrowse } from '@/hooks/useDecks';
import { useBlockedAuthors, withoutBlockedAuthors } from '@/lib/blocked-authors';

export default function BrowseDecksScreen() {
  const isMobile = useMobileLayout();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<DeckBrowseSort>(DEFAULT_DECK_BROWSE_SORT);
  const [filters, setFilters] = useDeckBrowseFilters();
  const [sortOpen, setSortOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const debouncedQuery = useDebounce(query, 350);

  const browseQuery = useImportedDecksBrowse({
    q: debouncedQuery.trim() || undefined,
    sort,
    filters,
  });

  const blockedAuthors = useBlockedAuthors();
  const decks = useMemo(
    () =>
      withoutBlockedAuthors(
        browseQuery.data?.pages.flatMap((page) => page.data) ?? [],
        blockedAuthors
      ),
    [browseQuery.data?.pages, blockedAuthors]
  );

  const hasActiveFilters =
    deckBrowseFiltersActive(filters) || debouncedQuery.trim().length > 0;

  return (
    <>
      <DecksListScreen
        variant="browse"
        title="Browse decks"
        subtitle="Public decklists from Piltover Archive"
        searchPlaceholder="Search decks, legends, or tags"
        query={query}
        onQueryChange={setQuery}
        decksQuery={{
          data: decks,
          isLoading: browseQuery.isLoading && !browseQuery.data,
          isFetching: browseQuery.isFetching,
          isError: browseQuery.isError,
          isLoadingError: browseQuery.isLoadingError,
          refetch: () =>
            void (browseQuery.isFetchNextPageError
              ? browseQuery.fetchNextPage()
              : browseQuery.refetch()),
        }}
        emptyTitle="No decks found"
        emptyDescription={
          hasActiveFilters
            ? 'Try a different search term or adjust your filters.'
            : 'Public decks will appear here when Piltover Archive is reachable.'
        }
        browseSearchActions={
          <View className="shrink-0 flex-row items-center gap-2">
            <DeckBrowseSortTrigger
              activeSort={sort}
              onPress={() => setSortOpen(true)}
              iconOnly={isMobile}
              open={isMobile && sortOpen}
            />
            {isMobile ? (
              <DeckBrowseFilterTrigger
                filters={filters}
                onPress={() => setFilterOpen(true)}
                iconOnly
                open={filterOpen}
              />
            ) : null}
          </View>
        }
        browseBelow={
          <>
            {isMobile ? null : (
              <DeckBrowseDesktopFilterBar
                filters={filters}
                onFiltersChange={setFilters}
              />
            )}
            <DeckBrowseActiveFilterChips
              filters={filters}
              onFiltersChange={setFilters}
            />
          </>
        }
        infiniteScroll={{
          hasNextPage: browseQuery.hasNextPage ?? false,
          isFetchingNextPage: browseQuery.isFetchingNextPage,
          fetchNextPage: () => void browseQuery.fetchNextPage(),
        }}
      />

      <DeckBrowseSortSheet
        visible={sortOpen}
        activeSort={sort}
        onClose={() => setSortOpen(false)}
        onSortChange={setSort}
      />
      {isMobile ? (
        <DeckBrowseFilterSheet
          visible={filterOpen}
          filters={filters}
          onClose={() => setFilterOpen(false)}
          onFiltersChange={setFilters}
        />
      ) : null}
    </>
  );
}
