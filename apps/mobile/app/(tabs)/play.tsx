import { PlayCenterRail } from '@/components/play/PlayCenterRail';
import { PlayScoreboard } from '@/components/play/PlayScoreboard';
import { PlaySetupSheet } from '@/components/play/PlaySetupSheet';
import { AppLoader } from '@/components/ui/app-loader';
import { toast } from '@/components/ui/toast.api';
import {
  adjustPoints,
  adjustXp,
  advanceMatchGame,
  createScoreTrackerState,
  getPlayFormat,
  matchSeriesWinner,
  parseScoreTrackerState,
  resetGame,
  setPlayFormat,
  setSeatLegend,
  type PlayFormatId,
  type ScoreTrackerState,
  type SeatLegend,
} from '@/lib/score-tracker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
} from 'react';
import { AppState, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const SAVED_GAME_KEY = 'riftbound_play_game';
const KEEP_AWAKE_TAG = 'play';

// The 3D engine is large, so it loads with the first roll.
const DiceTray = lazy<ComponentType<{ onClose: () => void }>>(() =>
  import('@/components/play/DiceTray').then(
    (module) => ({ default: module.DiceTray }),
    () => ({ default: DiceTrayUnavailable })
  )
);

function DiceTrayUnavailable({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    toast.error('The die could not be loaded.');
    onClose();
  }, [onClose]);
  return null;
}

async function loadSavedGame(): Promise<ScoreTrackerState> {
  try {
    const raw = await AsyncStorage.getItem(SAVED_GAME_KEY);
    const saved = raw ? parseScoreTrackerState(JSON.parse(raw)) : null;
    if (saved) return saved;
  } catch {
    // An unreadable save starts a new game.
  }
  return createScoreTrackerState('duel');
}

/** Hold the screen on while Play is the visible tab. */
function useKeepScreenOn() {
  useFocusEffect(
    useCallback(() => {
      const hold = () => {
        void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
      };
      hold();
      // Browsers release the lock when the page is hidden.
      const subscription = AppState.addEventListener('change', (status) => {
        if (status === 'active') hold();
      });
      return () => {
        subscription.remove();
        void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
      };
    }, [])
  );
}

export default function PlayScreen() {
  const [initialState, setInitialState] = useState<ScoreTrackerState | null>(null);

  useEffect(() => {
    void loadSavedGame().then(setInitialState);
  }, []);

  return initialState ? (
    <PlayBoard initialState={initialState} />
  ) : (
    <View className="flex-1 bg-background" />
  );
}

function PlayBoard({ initialState }: { initialState: ScoreTrackerState }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [state, setState] = useState(initialState);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [legendSeatId, setLegendSeatId] = useState<string | null>(null);
  const [diceOpen, setDiceOpen] = useState(false);

  useKeepScreenOn();

  useEffect(() => {
    void AsyncStorage.setItem(SAVED_GAME_KEY, JSON.stringify(state)).catch(
      () => undefined
    );
  }, [state]);

  const format = useMemo(() => getPlayFormat(state.format), [state.format]);

  const onAdjustPoints = useCallback((seatId: string, delta: number) => {
    setState((prev) => adjustPoints(prev, seatId, delta));
  }, []);

  const onAdjustXp = useCallback((seatId: string, delta: number) => {
    setState((prev) => adjustXp(prev, seatId, delta));
  }, []);

  const onSelectFormat = useCallback((formatId: PlayFormatId) => {
    setState((prev) => setPlayFormat(prev, formatId));
  }, []);

  const onSetLegend = useCallback((seatId: string, legend: SeatLegend | null) => {
    setState((prev) => setSeatLegend(prev, seatId, legend));
  }, []);

  const closeDice = useCallback(() => setDiceOpen(false), []);

  const openSettings = useCallback((seatId: string | null = null) => {
    setLegendSeatId(seatId);
    setSettingsOpen(true);
  }, []);

  return (
    <View
      className="flex-1 bg-background"
      // Left/right keep seats clear of the notch / rounded corners in landscape.
      style={{
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <PlayScoreboard
        state={state}
        onAdjustPoints={onAdjustPoints}
        onAdjustXp={onAdjustXp}
        onPressLegend={(seatId) => openSettings(seatId)}
        rail={
          <PlayCenterRail
            formatLabel={format.label}
            formatDescription={format.description}
            showNextGame={Boolean(format.trackMatchWins && state.winnerSeatId)}
            matchOver={matchSeriesWinner(state) !== null}
            onLeave={() => router.push('/(tabs)/search')}
            onReset={() => setState((prev) => resetGame(prev))}
            onOpenSettings={() => openSettings(null)}
            onRollDice={() => setDiceOpen(true)}
            onNextGame={() => setState((prev) => advanceMatchGame(prev))}
          />
        }
      />

      <PlaySetupSheet
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) setLegendSeatId(null);
        }}
        initialSeatId={legendSeatId}
        state={state}
        onSelectFormat={onSelectFormat}
        onSetLegend={onSetLegend}
        onAdvanceMatch={() => setState((prev) => advanceMatchGame(prev))}
      />

      {diceOpen ? (
        <Suspense
          fallback={
            <View className="absolute inset-0 z-50 items-center justify-center bg-background">
              <AppLoader size="md" />
            </View>
          }
        >
          <DiceTray onClose={closeDice} />
        </Suspense>
      ) : null}
    </View>
  );
}
