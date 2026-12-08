import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { View, Text, ScrollView, StyleSheet, TouchableOpacity, Linking, type LayoutChangeEvent } from 'react-native';
import { useRoute, useNavigation } from '@react-navigation/native';
import { Feather } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import { NativeContentRenderer } from '../components/NativeContentRenderer';
import { prefetchTopicNotes } from '../api/prefetchNotes';
import { FaqAccordion } from '../components/FaqAccordion';
import { extractFaqsFromNotes } from '../utils/faqParser';
import { COLORS, FONTS } from '../theme/colors';
import { Topic, TopicNotesPdf } from '../types/syllabus';
import { TopicPdfViewer } from '../components/TopicPdfViewer';
import { usePreventScreenCapture } from '../utils/screenCapture';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { topicNotesQuery } from '../api/queries';
import { syllabusSubjectQuery } from '../api/queries';
import { qk } from '../api/queryKeys';
import { getDoneTopics, setTopicDone } from '../db/syllabusProgress';
import { cleanMarkdown } from '../utils/responsive';
import { solutionMarkdownStyles, markdownRules } from '../theme/markdownStyles';
import { ScreenEmpty } from '../components/ScreenState';
import { AdBanner } from '../components/AdBanner';
import { PrevNextNav } from '../components/PrevNextNav';
import { VolumeScrollHint } from '../components/VolumeScrollHint';
import { useVolumeScroll } from '../utils/volumeScroll';
import { CircleLoader } from '../components/CircleLoader';
import { useContainerStyle } from '../components/ScreenContainer';
import { TopicListPane } from '../components/TopicListPane';
import { NoteFeedbackBar } from '../components/NoteFeedbackBar';
import { canShowTwoPanesIn, getListPaneWidth } from '../theme/layout';
import { useResponsive } from '../utils/responsive';

import { recordRecentNote } from '../utils/recentStudy';
import { userMessage } from '../utils/netError';
import { useAdminAccess } from '../admin/useAdminAccess';
import { can } from '../admin/adminLogic';
import { ManageNotesSheet } from '../components/ManageNotesSheet';
import { EditorModal } from '../admin/EditorFrame';

/** Same namespacing as SubjectSyllabusScreen's topicKey - must stay identical, the two screens read/write the same AsyncStorage key. */
const topicKey = (moduleId: string, topicId: string) => `${moduleId}:${topicId}`;

/** One volume press scrolls about a screenful of reading, as on the question list. */
const VOLUME_SCROLL_STEP = 320;

type NotesListEntry = {
  id: string;
  title: string;
  moduleId: string;
  moduleName: string;
  pdfSourceTopicId?: string;
};

/**
 * Per-topic study notes: the markdown+LaTeX writeup an admin can attach to a
 * syllabus topic. Opened from the notes icon on SubjectSyllabusScreen, which
 * only shows for a topic that actually has notes (topic.hasNotes), so this
 * screen never needs an Ask AI fallback for an empty topic.
 *
 * Notes are fetched here rather than carried in via route params: they are
 * excluded from the subject payload (see api/index.ts's getTopicNotes) so
 * that opening a subject never pulls every topic's markdown with it, and
 * fetched live, uncached, every time this screen opens, so an admin's edit
 * shows up immediately rather than behind the syllabus's day-long cache.
 *
 * The mark-complete button writes to the same device-local "done" storage
 * SubjectSyllabusScreen's tick uses - reading the notes is as much a sign of
 * having covered a topic as ticking it there, so this is just a second place
 * to flip the same bit.
 *
 * Prev/Next steps through every topic that has notes in the subject (the
 * flattened `notesList` SubjectSyllabusScreen builds), the same way
 * QuestionDetailScreen steps through a paper: via setParams rather than a
 * fresh push, so this screen instance (and its AdBanner) stays mounted
 * instead of a fresh ad load firing on every tap.
 */
export const TopicNotesScreen = () => {
  // Block screenshots and screen recording while reading notes or PDFs (Android FLAG_SECURE).
  usePreventScreenCapture();
  const frame = useContainerStyle('read', false);
  const { breakpoint } = useResponsive();
  // Two panes (the subject's topics beside the notes) when this screen's own
  // box can hold both (FR-L4), measured so the sidebar is already accounted for.
  const [rootWidth, setRootWidth] = useState(0);
  // Also set on the loading view below: React reuses that host element for the
  // real root, and react-native-web only observes an onLayout present at mount.
  const onRootLayout = useCallback(
    (e: LayoutChangeEvent) => setRootWidth(e.nativeEvent.layout.width),
    []
  );
  const twoPane = canShowTwoPanesIn(rootWidth);
  const route = useRoute<any>();
  const navigation = useNavigation<any>();
  const queryClient = useQueryClient();
  const {
    topic,
    subjectId,
    moduleId,
    moduleName,
    notesList,
    subjectName,
    semesterId,
    pdfSourceTopicId,
  } = (route.params ?? {}) as {
      topic?: Topic;
      // Deep-link entry (`syllabus/subject/:subjectId/topic/:topicId`, see the
      // linking config in App.tsx) carries ids only, no topic object - the
      // resolver effect below fills the rest in via setParams.
      topicId?: string;
      subjectId?: string;
      moduleId?: string;
      moduleName?: string;
      subjectName?: string;
      semesterId?: string;
      notesList?: NotesListEntry[];
      pdfSourceTopicId?: string;
    };
  const paramTopicId = !topic && typeof (route.params as any)?.topicId === 'string'
    ? (route.params as any).topicId as string
    : undefined;
  const [resolvingTopic, setResolvingTopic] = useState(Boolean(paramTopicId));
  const [topicNotFound, setTopicNotFound] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const admin = useAdminAccess();
  // Server re-checks the grant on every call; this only decides whether the
  // pencil is shown (same pattern as ManagePaperSheet on the question list).
  const canEditNotes =
    can(admin.tools, 'manage_notes', 'update') || can(admin.tools, 'manage_notes', '*');
  const scrollRef = useRef<ScrollView>(null);

  // Resolves a bare deep-link topic id into the full params every other entry
  // point provides, via setParams so the whole screen below keeps reading
  // route.params untouched. Prefers the cached subject payload (already there
  // when arriving from SubjectSyllabusScreen) and falls back to a fetch.
  useEffect(() => {
    if (topic) {
      setResolvingTopic(false);
      return;
    }
    if (!subjectId || !paramTopicId) return;
    let cancelled = false;
    setResolvingTopic(true);
    setTopicNotFound(false);
    (async () => {
      try {
        // Cached copy if present, otherwise fetched.
        const modules: any[] =
          (await queryClient.ensureQueryData(syllabusSubjectQuery(subjectId)))?.modules ?? [];
        if (cancelled) return;
        for (const m of modules) {
          const t = (m.topics || []).find((x: any) => x.id === paramTopicId);
          if (t) {
            navigation.setParams({
              topic: { id: t.id, title: t.title, hasNotes: t.hasNotes },
              moduleId: m.id,
              moduleName: m.title,
            });
            return;
          }
        }
        setTopicNotFound(true);
      } catch {
        if (!cancelled) setTopicNotFound(true);
      } finally {
        if (!cancelled) setResolvingTopic(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [navigation, subjectId, paramTopicId, topic]);

  const notesEnabled = Boolean(subjectId && topic?.id);
  const notesQ = useQuery({
    ...topicNotesQuery(subjectId ?? '', topic?.id ?? ''),
    enabled: notesEnabled,
  });
  // A cached copy shows at once while React Query revalidates in the
  // background (staleTime 0, never persisted - see topicNotesQuery).
  const notes: string | undefined = notesQ.data ? notesQ.data.notes || undefined : topic?.notes;
  const ownPdf: TopicNotesPdf | null = notesQ.data ? (notesQ.data.pdf ?? null) : (topic?.pdf ?? null);
  const [resolvedFallbackPdfTopicId, setResolvedFallbackPdfTopicId] = useState<string | undefined>(
    undefined
  );
  const effectivePdfSourceTopicId = pdfSourceTopicId ?? resolvedFallbackPdfTopicId;
  const needsFallbackPdf = Boolean(
    subjectId &&
      effectivePdfSourceTopicId &&
      effectivePdfSourceTopicId !== topic?.id &&
      !notesQ.isPending &&
      !ownPdf &&
      !notes
  );
  const fallbackPdfQ = useQuery({
    ...topicNotesQuery(subjectId ?? '', effectivePdfSourceTopicId ?? ''),
    enabled: needsFallbackPdf,
  });
  const pdf: TopicNotesPdf | null = ownPdf ?? fallbackPdfQ.data?.pdf ?? null;
  const { notesBody, faqs } = useMemo(() => {
    return extractFaqsFromNotes(pdf ? undefined : notes);
  }, [notes, pdf]);
  const loading = (notesEnabled && notesQ.isPending) || (needsFallbackPdf && fallbackPdfQ.isPending);
  const error: string | null = notesQ.error
    ? userMessage(notesQ.error, 'Could not load notes.')
    : null;
  const [done, setDone] = useState(false);
  const [localNotesList, setLocalNotesList] = useState<NotesListEntry[] | undefined>(notesList);

  useEffect(() => {
    setResolvedFallbackPdfTopicId(undefined);
    if (!subjectId) return;
    const needList = !(notesList && notesList.length > 1);
    const needFallback = !pdfSourceTopicId && Boolean(topic?.id);
    if (!needList && !needFallback) return;
    let cancelled = false;

    const getFallbackId = (m: any): string | undefined =>
      (m.topics || []).length > 1 &&
      m.topics[0]?.hasPdf &&
      m.topics.slice(1).every((o: any) => !o.hasPdf)
        ? m.topics[0].id
        : undefined;

    const flatten = (modules: any[]): NotesListEntry[] =>
      modules.flatMap((m: any) => {
        const fbId = getFallbackId(m);
        return (m.topics || [])
          .filter((t: any) => t.hasNotes || t.hasPdf || fbId)
          .map((t: any) => ({
            id: t.id,
            title: t.title,
            moduleId: m.id,
            moduleName: m.title,
            ...(!t.hasPdf && fbId ? { pdfSourceTopicId: fbId } : {}),
          }));
      });

    (async () => {
      try {
        const subject = await queryClient.ensureQueryData(syllabusSubjectQuery(subjectId));
        if (cancelled) return;
        const modules = (subject as any)?.modules ?? [];
        if (needList) {
          const flattened = flatten(modules);
          if (flattened.length > 0) setLocalNotesList(flattened);
        }
        if (needFallback && topic?.id) {
          const mod = modules.find((m: any) =>
            (m.topics || []).some((t: any) => t.id === topic.id)
          );
          if (mod) {
            const fbId = getFallbackId(mod);
            if (fbId && fbId !== topic.id) setResolvedFallbackPdfTopicId(fbId);
          }
        }
      } catch {}
    })();

    return () => {
      cancelled = true;
    };
  }, [subjectId, notesList, pdfSourceTopicId, topic?.id]);

  // Record if topic notes are already attached
  useEffect(() => {
    if (topic?.notes && subjectId && moduleId && topic?.id && topic?.title) {
      void recordRecentNote({
        topicId: topic.id,
        topicTitle: topic.title,
        moduleId,
        moduleName: moduleName || 'Module',
        subjectId,
        subjectName: subjectName || 'Subject',
        semesterId,
      });
    }
  }, [topic?.id, topic?.notes, subjectId, moduleId, moduleName, subjectName, semesterId]);

  const openYouTubeSearch = () => {
    if (!topic?.title) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const query = subjectName ? `${topic.title} ${subjectName} lecture` : `${topic.title} lecture`;
    const url = `https://www.google.com/search?q=${encodeURIComponent(query + ' site:youtube.com')}&tbm=vid`;
    WebBrowser.openBrowserAsync(url, {
      toolbarColor: COLORS.card,
      controlsColor: COLORS.primary,
      secondaryToolbarColor: COLORS.background,
      showTitle: true,
      enableBarCollapsing: true,
    }).catch(() => {
      Linking.openURL(url).catch((err) => console.warn('Could not open video search:', err));
    });
  };

  useEffect(() => {
    if (!topic?.title) return;
    navigation.setOptions({
      headerRight: () => (
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          {canEditNotes && subjectId && topic?.id && moduleId ? (
            <TouchableOpacity
              onPress={() => setEditOpen(true)}
              activeOpacity={0.7}
              style={{ padding: 8 }}
              accessibilityLabel={`Edit notes for ${topic.title}`}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Feather name="edit-3" size={19} color={COLORS.primary} />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={openYouTubeSearch}
            activeOpacity={0.7}
            style={{ padding: 8, marginRight: -4 }}
            accessibilityLabel={`Search YouTube for ${topic.title}`}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Feather name="youtube" size={20} color="#e02424" />
          </TouchableOpacity>
        </View>
      ),
    });
  }, [navigation, topic?.title, subjectName, canEditNotes, subjectId, topic?.id, moduleId]);

  // Once the notes or PDF arrive (including inherited module PDF): remember as recently read.
  const fetchedNotes = notesQ.data?.notes;
  const fetchedPdf = notesQ.data?.pdf ?? fallbackPdfQ.data?.pdf;
  useEffect(() => {
    if ((!fetchedNotes && !fetchedPdf) || !subjectId || !topic?.id || !moduleId || !topic.title) return;
    void recordRecentNote({
      topicId: topic.id,
      topicTitle: topic.title,
      moduleId,
      moduleName: moduleName || 'Module',
      subjectId,
      subjectName: subjectName || 'Subject',
      semesterId,
    });
  }, [fetchedNotes, fetchedPdf, subjectId, topic?.id, topic?.title, moduleId, moduleName, subjectName, semesterId]);

  // The cached syllabus lists a topic the server no longer has.
  useEffect(() => {
    if (!notesQ.error || !subjectId) return;
    if (userMessage(notesQ.error, '').includes('not found')) {
      void queryClient.invalidateQueries({ queryKey: qk.syllabusSubject(subjectId) });
    }
  }, [notesQ.error, subjectId, queryClient]);

  useEffect(() => {
    if (!subjectId || !moduleId || !topic?.id) return;
    let cancelled = false;
    getDoneTopics(subjectId).then((doneSet) => {
      if (!cancelled) setDone(doneSet.has(topicKey(moduleId, topic.id)));
    });
    return () => {
      cancelled = true;
    };
  }, [subjectId, moduleId, topic?.id]);

  const layoutHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const scrollOffsetRef = useRef(0);
  const [showVolumeHint, setShowVolumeHint] = useState(false);

  const markAsDone = useCallback(async () => {
    if (done || !subjectId || !moduleId || !topic?.id) return;
    const key = topicKey(moduleId, topic.id);
    setDone(true);
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {}
    await setTopicDone(subjectId, key, true);
  }, [done, subjectId, moduleId, topic?.id]);

  const handleScroll = (e: any) => {
    scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
    if (done) return;
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const paddingToBottom = 40;
    if (layoutMeasurement.height + contentOffset.y >= contentSize.height - paddingToBottom) {
      void markAsDone();
    }
  };

  useEffect(() => {
    if (done || loading || !notes) return;
    const timer = setTimeout(() => {
      if (
        layoutHeightRef.current > 0 &&
        contentHeightRef.current > 0 &&
        contentHeightRef.current <= layoutHeightRef.current + 40
      ) {
        void markAsDone();
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [done, loading, notes, markAsDone]);

  useVolumeScroll(
    useCallback((direction) => {
      const delta = direction === 'down' ? VOLUME_SCROLL_STEP : -VOLUME_SCROLL_STEP;
      // Clamped at both ends so holding a button past the end does not build
      // up an offset that then takes several presses to scroll back out of.
      const maxOffset = Math.max(0, contentHeightRef.current - layoutHeightRef.current);
      const nextOffset = Math.min(maxOffset, Math.max(0, scrollOffsetRef.current + delta));
      scrollOffsetRef.current = nextOffset;
      scrollRef.current?.scrollTo({ y: nextOffset, animated: true });
    }, []),
    useCallback(() => setShowVolumeHint(true), [])
  );

  const currentIndex = localNotesList?.findIndex((t) => t.id === topic?.id) ?? -1;
  const prevEntry = localNotesList && currentIndex > 0 ? localNotesList[currentIndex - 1] : null;
  const nextEntry =
    localNotesList && currentIndex >= 0 && currentIndex < localNotesList.length - 1
      ? localNotesList[currentIndex + 1]
      : null;

  // Once this note is on screen, quietly load the next topic's note, so Next
  // opens instantly instead of waiting on the network.
  useEffect(() => {
    if (loading || !notes) return;
    prefetchTopicNotes(subjectId, [nextEntry?.id]);
  }, [loading, notes, subjectId, nextEntry?.id]);

  const goToTopic = (entry: NotesListEntry) => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    navigation.setParams({
      topic: { id: entry.id, title: entry.title },
      // Kept in sync so a stale deep-link topicId never shadows the topic
      // object on the next render.
      topicId: entry.id,
      moduleId: entry.moduleId,
      moduleName: entry.moduleName,
      pdfSourceTopicId: entry.pdfSourceTopicId,
    });
  };

  if (!topic) {
    return (
      <View style={styles.centerContainer} onLayout={onRootLayout}>
        {topicNotFound ? (
          <ScreenEmpty message="Topic not found." />
        ) : (
          <CircleLoader color={COLORS.primary} dotSize={6} size={40} />
        )}
      </View>
    );
  }

  return (
    <View
      style={[styles.container, twoPane && styles.containerRow]}
      onLayout={onRootLayout}
    >
      {twoPane && localNotesList && localNotesList.length > 1 && (
        <TopicListPane
          entries={localNotesList}
          selectedId={topic.id}
          title={subjectName}
          width={getListPaneWidth(breakpoint)}
          onSelect={goToTopic}
        />
      )}
      <View style={styles.detailColumn}>
        {!loading && pdf ? (
          <View style={styles.pdfFill}>
            <TopicPdfViewer pdf={pdf} />
          </View>
        ) : (
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.scroll,
          frame,
          // Centre the loader in the empty content area, as QuestionDetail does.
          loading && styles.scrollLoading,
        ]}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        onContentSizeChange={(_w, h) => {
          contentHeightRef.current = h;
        }}
        onLayout={(e) => {
          layoutHeightRef.current = e.nativeEvent.layout.height;
        }}
      >
        {loading ? (
          <CircleLoader color={COLORS.primary} dotSize={6} size={40} />
        ) : notes ? (
          <View style={styles.notesBody}>
            <NativeContentRenderer content={notesBody} fontSize={16} progressive />
            {faqs.length > 0 && <FaqAccordion items={faqs} />}
            {subjectId && (
              <NoteFeedbackBar
                subjectId={subjectId}
                topicId={topic.id}
                topicTitle={topic.title}
                subjectName={subjectName}
              />
            )}
          </View>
        ) : (
          <View style={styles.empty}>
            <Feather name="file-text" size={22} color={COLORS.textSubtle} />
            <Text style={styles.emptyText}>
              {error || 'No notes have been written for this topic yet.'}
            </Text>
          </View>
        )}


        {!loading && (prevEntry || nextEntry) && (
          <View style={styles.navSection}>
            <PrevNextNav
              prev={
                prevEntry
                  ? { label: prevEntry.title, sublabel: 'Previous topic', onPress: () => goToTopic(prevEntry) }
                  : null
              }
              next={
                nextEntry
                  ? { label: nextEntry.title, sublabel: 'Next topic', onPress: () => goToTopic(nextEntry) }
                  : null
              }
            />
          </View>
        )}
      </ScrollView>
        )}

      <VolumeScrollHint
        visible={showVolumeHint}
        onHide={() => setShowVolumeHint(false)}
        bottomOffset={16}
      />

        <AdBanner />
      </View>

      {/* Admin notes editor: same screen, pencil-gated. No separate browser. */}
      <EditorModal visible={editOpen} onRequestClose={() => setEditOpen(false)}>
            {subjectId && topic?.id && moduleId ? (
              <ManageNotesSheet
                subjectId={subjectId}
                moduleId={moduleId ?? ''}
                topicId={topic.id}
                topicTitle={topic.title}
                initialNotes={notes ?? ''}
                initialPdf={ownPdf}
                onSaved={() => {
                  setEditOpen(false);
                  void notesQ.refetch();
                  void queryClient.invalidateQueries({ queryKey: qk.syllabusSubject(subjectId) });
                }}
                onClose={() => setEditOpen(false)}
              />
            ) : null}
          </EditorModal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  containerRow: { flexDirection: 'row' },
  // Takes the rest of the row beside the topic pane; a plain fill otherwise.
  detailColumn: { flex: 1, minWidth: 0 },
  centerContainer: {
    flex: 1,
    backgroundColor: COLORS.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { padding: 16 },
  scrollLoading: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  notesBody: { paddingBottom: 8 },
  navSection: { marginTop: 18 },
  pdfFill: { flex: 1 },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 10,
  },
  emptyText: {
    fontSize: 13,
    color: COLORS.textSubtle,
    textAlign: 'center',
    maxWidth: 260,
  },
});
