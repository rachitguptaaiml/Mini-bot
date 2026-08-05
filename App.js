import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Image,
  Modal,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { fetch as expoFetch } from 'expo/fetch';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GROQ_API_KEY, TAVILY_API_KEY } from '@env';

const GROQ_MODEL = 'llama-3.3-70b-versatile';
const GROQ_VISION_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';
const SYSTEM_PROMPT =
  "You are a helpful, friendly AI assistant built into a mobile app called 'MiniBot'. You have access to a web_search tool — use it whenever a question needs current information (scores, news, weather, prices, schedules, or anything that could have changed recently or that you're not certain about). Keep answers clear and reasonably concise unless the user asks for depth.";

const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for current, real-time information. Use this for anything time-sensitive: live scores, news, weather, prices, schedules, or facts that may have changed since training.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query — be specific and concise.',
        },
      },
      required: ['query'],
    },
  },
};

const STORAGE_KEY = 'minibot:conversations';
const WELCOME_MESSAGE = {
  id: 'welcome',
  role: 'assistant',
  content: "Hey! I'm your AI assistant. Ask me anything.",
};

const makeNewConversation = () => ({
  id: Date.now().toString(),
  title: 'New chat',
  messages: [WELCOME_MESSAGE],
  updatedAt: Date.now(),
});

const deriveTitle = (messages) => {
  const firstUserMsg = messages.find((m) => m.role === 'user' && m.content);
  if (!firstUserMsg) return 'New chat';
  const text = firstUserMsg.content.trim();
  return text.length > 40 ? text.slice(0, 40) + '…' : text;
};

const performWebSearch = async (query) => {
  try {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: TAVILY_API_KEY,
        query,
        search_depth: 'basic',
        max_results: 5,
        include_answer: true,
      }),
    });

    if (!response.ok) {
      return `Search failed with status ${response.status}.`;
    }

    const data = await response.json();

    const parts = [];
    if (data.answer) {
      parts.push(`Quick answer: ${data.answer}`);
    }
    if (Array.isArray(data.results)) {
      data.results.slice(0, 5).forEach((r, i) => {
        parts.push(`${i + 1}. ${r.title}\n${r.content}\nSource: ${r.url}`);
      });
    }
    return parts.join('\n\n') || 'No results found.';
  } catch (err) {
    return `Search error: ${err.message}`;
  }
};

export default function App() {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [historyVisible, setHistoryVisible] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [pendingImage, setPendingImage] = useState(null);
  const listRef = useRef(null);
  const revealQueueRef = useRef({});
  const revealedLengthRef = useRef({});
  const revealTimerRef = useRef(null);

  const activeConversation = conversations.find((c) => c.id === activeId) || null;
  const messages = activeConversation?.messages || [];

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        const saved = raw ? JSON.parse(raw) : [];
        if (saved.length > 0) {
          setConversations(saved);
          setActiveId(saved[0].id);
        } else {
          const fresh = makeNewConversation();
          setConversations([fresh]);
          setActiveId(fresh.id);
        }
      } catch {
        const fresh = makeNewConversation();
        setConversations([fresh]);
        setActiveId(fresh.id);
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(conversations)).catch(() => {});
  }, [conversations, loaded]);

  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100);
    }
  }, [messages.length, activeId]);

  const updateActiveMessages = useCallback(
    (updater) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== activeId) return c;
          const nextMessages = typeof updater === 'function' ? updater(c.messages) : updater;
          return {
            ...c,
            messages: nextMessages,
            title: c.title === 'New chat' ? deriveTitle(nextMessages) : c.title,
            updatedAt: Date.now(),
          };
        })
      );
    },
    [activeId]
  );

  const startNewChat = () => {
    const fresh = makeNewConversation();
    setConversations((prev) => [fresh, ...prev]);
    setActiveId(fresh.id);
    setHistoryVisible(false);
    setInput('');
    setPendingImage(null);
  };

  const switchConversation = (id) => {
    setActiveId(id);
    setHistoryVisible(false);
    setInput('');
    setPendingImage(null);
  };

  const deleteConversation = (id) => {
    Alert.alert('Delete chat?', 'This will permanently remove this conversation.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setConversations((prev) => {
            const next = prev.filter((c) => c.id !== id);
            if (id === activeId) {
              if (next.length > 0) {
                setActiveId(next[0].id);
              } else {
                const fresh = makeNewConversation();
                setActiveId(fresh.id);
                return [fresh];
              }
            }
            return next;
          });
        },
      },
    ]);
  };

  const CHARS_PER_TICK = 3;
  const TICK_MS = 20;

  const ensureRevealLoopRunning = (assistantId) => {
    if (revealTimerRef.current) return;

    revealTimerRef.current = setInterval(() => {
      const fullText = revealQueueRef.current[assistantId] || '';
      const shown = revealedLengthRef.current[assistantId] || 0;

      if (shown >= fullText.length) return;

      const nextLen = Math.min(shown + CHARS_PER_TICK, fullText.length);
      revealedLengthRef.current[assistantId] = nextLen;
      const visibleText = fullText.slice(0, nextLen);

      updateActiveMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: visibleText } : m))
      );
    }, TICK_MS);
  };

  const stopRevealLoopWhenDone = (assistantId) => {
    const check = setInterval(() => {
      const fullText = revealQueueRef.current[assistantId] || '';
      const shown = revealedLengthRef.current[assistantId] || 0;
      if (shown >= fullText.length) {
        clearInterval(check);
        if (revealTimerRef.current) {
          clearInterval(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        delete revealQueueRef.current[assistantId];
        delete revealedLengthRef.current[assistantId];
      }
    }, 50);
  };

  // Instantly reveals full text with no drip-feed, used for non-streaming responses.
  const revealInstantly = (assistantId, text) => {
    revealQueueRef.current[assistantId] = text;
    revealedLengthRef.current[assistantId] = text.length;
    updateActiveMessages((prev) =>
      prev.map((m) => (m.id === assistantId ? { ...m, content: text } : m))
    );
    delete revealQueueRef.current[assistantId];
    delete revealedLengthRef.current[assistantId];
  };

  const pickImage = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Permission needed', 'Please allow photo access to attach images.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      base64: true,
      quality: 0.6,
    });

    if (result.canceled || !result.assets?.[0]) return;

    const asset = result.assets[0];
    const mimeType = asset.mimeType || 'image/jpeg';

    setPendingImage({
      uri: asset.uri,
      base64: asset.base64,
      mimeType,
    });
  };

  const removePendingImage = () => setPendingImage(null);

  const sendMessage = async () => {
    const trimmed = input.trim();
    if ((!trimmed && !pendingImage) || loading || !activeId) return;

    const attachedImage = pendingImage;
    const userMsg = {
      id: Date.now().toString(),
      role: 'user',
      content: trimmed || (attachedImage ? 'What do you see in this image?' : ''),
      imageUri: attachedImage?.uri || null,
    };

    const newMessages = [...messages, userMsg];
    updateActiveMessages(newMessages);
    setInput('');
    setPendingImage(null);
    setLoading(true);

    const assistantId = Date.now().toString() + '-a';
    updateActiveMessages((prev) => [...prev, { id: assistantId, role: 'assistant', content: '' }]);

    const modelToUse = attachedImage ? GROQ_VISION_MODEL : GROQ_MODEL;

    // Only send the last 20 messages of history to the API — long conversations
    // (especially ones with past image turns) can otherwise balloon the request
    // past Groq's size limit. The full history still stays saved locally.
    const MAX_HISTORY_MESSAGES = 20;
    const recentMessages = newMessages.slice(-MAX_HISTORY_MESSAGES);

    try {
      const apiMessages = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...recentMessages.map((m) => {
          // Only the current turn's image (if any) gets sent as base64.
          // Older messages send text only, even if they originally had an image,
          // to avoid the payload ballooning as the conversation grows.
          if (m.id === userMsg.id && attachedImage) {
            return {
              role: m.role,
              content: [
                { type: 'text', text: m.content },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${attachedImage.mimeType};base64,${attachedImage.base64}`,
                  },
                },
              ],
            };
          }
          return { role: m.role, content: m.content || '' };
        }),
      ];

      if (!attachedImage) {
        // --- Text path: local tool calling with web_search ---
        // Uses plain global fetch (not expo/fetch) because expo/fetch routes
        // through Expo's local dev server in development, which has its own
        // body-size handling quirks. expo/fetch is only needed for the
        // streaming vision path below.
        let workingMessages = [...apiMessages];
        let finalReplyText = null;
        let usedSearch = false;
        const MAX_TOOL_ROUNDS = 3;

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${GROQ_API_KEY}`,
            },
            body: JSON.stringify({
              model: GROQ_MODEL,
              messages: workingMessages,
              temperature: 0.7,
              tools: [WEB_SEARCH_TOOL],
              tool_choice: 'auto',
            }),
          });

          const responseText = await response.text();
          let data;
          try {
            data = JSON.parse(responseText);
          } catch {
            data = null;
          }

          if (!response.ok) {
            throw new Error(
              data?.error?.message ||
                `Request failed (${response.status}): ${responseText.slice(0, 200)}`
            );
          }

          const message = data.choices?.[0]?.message;
          const toolCalls = message?.tool_calls;

          if (toolCalls && toolCalls.length > 0) {
            usedSearch = true;
            workingMessages.push(message);

            for (const toolCall of toolCalls) {
              let query = '';
              try {
                query = JSON.parse(toolCall.function.arguments)?.query || '';
              } catch {
                query = '';
              }
              const searchResult = await performWebSearch(query);
              workingMessages.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                content: searchResult,
              });
            }
            continue; // send results back to the model for the next round
          }

          finalReplyText = message?.content?.trim() || '';
          break;
        }

        if (!finalReplyText) {
          updateActiveMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: '(no response)' } : m))
          );
        } else {
          revealInstantly(assistantId, finalReplyText);
          if (usedSearch) {
            updateActiveMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, searchedWeb: true } : m))
            );
          }
        }
      } else {
        // --- Streaming path (vision model) ---
        const response = await expoFetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${GROQ_API_KEY}`,
          },
          body: JSON.stringify({
            model: modelToUse,
            messages: apiMessages,
            temperature: 0.7,
            stream: true,
          }),
        });

        if (!response.ok || !response.body) {
          const errText = await response.text().catch(() => '');
          throw new Error(errText || 'Request failed');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fullText = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop();

          for (const line of lines) {
            const trimmedLine = line.trim();
            if (!trimmedLine.startsWith('data:')) continue;
            const payload = trimmedLine.slice(5).trim();
            if (payload === '[DONE]') continue;

            try {
              const json = JSON.parse(payload);
              const delta = json.choices?.[0]?.delta?.content;
              if (delta) {
                fullText += delta;
                revealQueueRef.current[assistantId] = fullText;
                ensureRevealLoopRunning(assistantId);
              }
            } catch {
              // ignore malformed chunk
            }
          }
        }

        if (!fullText) {
          updateActiveMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: '(no response)' } : m))
          );
        } else {
          stopRevealLoopWhenDone(assistantId);
        }
      }
    } catch (err) {
      if (revealTimerRef.current) {
        clearInterval(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      delete revealQueueRef.current[assistantId];
      delete revealedLengthRef.current[assistantId];
      updateActiveMessages((prev) => prev.filter((m) => m.id !== assistantId));
      Alert.alert('Error', err.message || 'Something went wrong talking to the model.');
    } finally {
      setLoading(false);
    }
  };

  const renderItem = ({ item }) => {
    const isUser = item.role === 'user';
    return (
      <View style={[styles.bubbleRow, { justifyContent: isUser ? 'flex-end' : 'flex-start' }]}>
        <View style={[styles.bubble, isUser ? styles.userBubble : styles.assistantBubble]}>
          {item.imageUri && <Image source={{ uri: item.imageUri }} style={styles.messageImage} />}
          {item.searchedWeb && (
            <View style={styles.searchBadge}>
              <Text style={styles.searchBadgeText}>🔍 Searched the web</Text>
            </View>
          )}
          {!!item.content && (
            <Text style={isUser ? styles.userText : styles.assistantText}>{item.content}</Text>
          )}
        </View>
      </View>
    );
  };

  const renderHistoryItem = ({ item }) => {
    const isActive = item.id === activeId;
    return (
      <TouchableOpacity
        style={[styles.historyItem, isActive && styles.historyItemActive]}
        onPress={() => switchConversation(item.id)}
        onLongPress={() => deleteConversation(item.id)}
      >
        <Text style={styles.historyItemText} numberOfLines={1}>
          {item.title}
        </Text>
        <TouchableOpacity
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={() => deleteConversation(item.id)}
        >
          <Text style={styles.historyDeleteText}>×</Text>
        </TouchableOpacity>
      </TouchableOpacity>
    );
  };

  const sortedConversations = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <StatusBar style="light" />
        <View style={styles.header}>
          <TouchableOpacity style={styles.headerSideButton} onPress={() => setHistoryVisible(true)}>
            <Text style={styles.headerIconText}>☰</Text>
          </TouchableOpacity>
          <View style={{ alignItems: 'center' }}>
            <Text style={styles.headerTitle}>MiniBot</Text>
            <Text style={styles.headerSubtitle}>Now with live search</Text>
          </View>
          <TouchableOpacity style={styles.headerSideButton} onPress={startNewChat}>
            <Text style={styles.headerIconText}>＋</Text>
          </TouchableOpacity>
        </View>

        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
        >
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
            contentContainerStyle={styles.listContent}
            onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          />

          {loading && messages[messages.length - 1]?.content === '' && (
            <View style={styles.typingRow}>
              <Text style={styles.typingText}>thinking…</Text>
            </View>
          )}

          <View style={styles.inputBar}>
            {pendingImage && (
              <View style={styles.previewStrip}>
                <Image source={{ uri: pendingImage.uri }} style={styles.previewThumb} />
                <TouchableOpacity onPress={removePendingImage} style={styles.removePreviewBtn}>
                  <Text style={styles.removePreviewText}>×</Text>
                </TouchableOpacity>
              </View>
            )}
            <View style={styles.inputRow}>
              <TouchableOpacity style={styles.attachButton} onPress={pickImage}>
                <Text style={styles.attachButtonText}>＋</Text>
              </TouchableOpacity>
              <TextInput
                style={styles.input}
                value={input}
                onChangeText={setInput}
                placeholder="Message MiniBot..."
                placeholderTextColor="#8e8ea0"
                multiline
              />
              <TouchableOpacity
                style={[
                  styles.sendButton,
                  !(input.trim() || pendingImage) && styles.sendButtonDisabled,
                ]}
                onPress={sendMessage}
                disabled={!(input.trim() || pendingImage) || loading}
              >
                <Text style={styles.sendButtonText}>↑</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>

        <Modal
          visible={historyVisible}
          animationType="slide"
          transparent
          onRequestClose={() => setHistoryVisible(false)}
        >
          <View style={styles.modalOverlay}>
            <TouchableOpacity
              style={styles.modalBackdrop}
              activeOpacity={1}
              onPress={() => setHistoryVisible(false)}
            />
            <View style={styles.historyPanel}>
              <View style={styles.historyPanelHeader}>
                <Text style={styles.historyPanelTitle}>Chats</Text>
                <TouchableOpacity onPress={startNewChat} style={styles.newChatButton}>
                  <Text style={styles.newChatButtonText}>＋ New chat</Text>
                </TouchableOpacity>
              </View>
              <FlatList
                data={sortedConversations}
                keyExtractor={(item) => item.id}
                renderItem={renderHistoryItem}
                contentContainerStyle={{ paddingBottom: 20 }}
              />
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0f0f13' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#26262e',
  },
  headerSideButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerIconText: { color: '#e6e6eb', fontSize: 20 },
  headerTitle: { color: '#f5f5f7', fontSize: 17, fontWeight: '600' },
  headerSubtitle: { color: '#8e8ea0', fontSize: 12, marginTop: 2 },
  listContent: { padding: 16, paddingBottom: 8 },
  bubbleRow: { flexDirection: 'row', marginBottom: 12 },
  bubble: { maxWidth: '82%', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 10 },
  userBubble: { backgroundColor: '#3a3aff', borderBottomRightRadius: 4 },
  assistantBubble: { backgroundColor: '#1c1c22', borderBottomLeftRadius: 4 },
  userText: { color: '#fff', fontSize: 15.5, lineHeight: 21 },
  assistantText: { color: '#e6e6eb', fontSize: 15.5, lineHeight: 21 },
  typingRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 6, gap: 6 },
  typingText: { color: '#8e8ea0', fontSize: 13 },
  inputBar: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#26262e',
    backgroundColor: '#0f0f13',
  },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  previewStrip: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  previewThumb: { width: 56, height: 56, borderRadius: 10 },
  removePreviewBtn: {
    marginLeft: -14,
    marginTop: -34,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#1c1c22',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#0f0f13',
  },
  removePreviewText: { color: '#fff', fontSize: 14, lineHeight: 16 },
  attachButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#1c1c22',
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachButtonText: { color: '#e6e6eb', fontSize: 20, fontWeight: '600' },
  messageImage: { width: 220, height: 220, borderRadius: 12, marginBottom: 6 },
  searchBadge: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(58,58,255,0.15)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 6,
  },
  searchBadgeText: {
    color: '#9d9dff',
    fontSize: 11.5,
    fontWeight: '600',
  },
  input: {
    flex: 1,
    backgroundColor: '#1c1c22',
    color: '#f5f5f7',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 10,
    fontSize: 15.5,
    maxHeight: 120,
  },
  sendButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#3a3aff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonDisabled: { backgroundColor: '#2a2a35' },
  sendButtonText: { color: '#fff', fontSize: 20, fontWeight: '600' },
  modalOverlay: { flex: 1, flexDirection: 'row' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
  historyPanel: {
    width: '78%',
    backgroundColor: '#16161c',
    paddingTop: 60,
    paddingHorizontal: 16,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: '#26262e',
  },
  historyPanelHeader: { marginBottom: 16 },
  historyPanelTitle: { color: '#f5f5f7', fontSize: 20, fontWeight: '700', marginBottom: 12 },
  newChatButton: { backgroundColor: '#3a3aff', borderRadius: 12, paddingVertical: 10, alignItems: 'center' },
  newChatButtonText: { color: '#fff', fontWeight: '600', fontSize: 14.5 },
  historyItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 13,
    paddingHorizontal: 12,
    borderRadius: 10,
    marginBottom: 4,
  },
  historyItemActive: { backgroundColor: '#232330' },
  historyItemText: { color: '#e6e6eb', fontSize: 14.5, flex: 1, marginRight: 8 },
  historyDeleteText: { color: '#8e8ea0', fontSize: 18, paddingHorizontal: 4 },
});
