import type { FunctionInfo } from '../core/types';
import { CONFIG } from '../core/config';
import { createLogger } from '@extension/shared/lib/logger';
import { readRecords } from './jsonRecords';

/**
 * JSON function call line types
 */

const logger = createLogger('parseJSONLine');

interface JSONFunctionLine {
  type: 'function_call_start' | 'description' | 'parameter' | 'function_call_end';
  name?: string;
  call_id?: number | string;
  text?: string;
  key?: string;
  value?: any;
}

/**
 * State for tracking JSON function call parsing
 */
interface JSONFunctionState {
  hasFunctionStart: boolean;
  hasFunctionEnd: boolean;
  functionName: string | null;
  callId: string | null;
  description: string | null;
  parameterCount: number;
  lines: JSONFunctionLine[];
}

/**
 * Strip Language tags and prefixes from a line
 * Handles various formats:
 * - Language identifiers: json, jsonl, javascript, typescript, python, etc.
 * - Copy code buttons: "Copy code", "copy", etc.
 * - Combined formats: "jsonCopy code", "javascriptcopy", etc.
 * - Markdown code fence indicators: ```json, ```javascript, etc.
 * - Multiple spaces and case variations
 */
export const stripLanguageTags = (line: string): string => {
  const trimmed = line.trim();

  // First, strip markdown code fence markers (```)
  let cleaned = trimmed.replace(
    /^```\s*(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)?\s*/i,
    '',
  );

  // Then strip language tags with optional "copy" or "copy code" suffix
  // Supports: json, jsonCopy, json Copy, json copy code, jsonCopycode, jsonlCopy code, etc.
  // IMPORTANT: Order matters! Longer language names must come first (e.g., jsonl before json)
  cleaned = cleaned.replace(
    /^(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)(\s*copy(\s*code)?)?\s*/i,
    '',
  );

  // Strip standalone "copy" or "copy code" buttons that might remain
  cleaned = cleaned.replace(/^[cC]opy(\s+code)?\s*/i, '');

  return cleaned;
};

/** The call's own JSON, without labels the site puts around it. */
export const extractCleanContent = (content: string): string => {
  const records = readRecords(content);
  return records.length ? records.map(r => r.text).join('\n') : content.trim();
};

/**
 * Split a block that may contain MULTIPLE function-call groups into one string
 * per group. A segment opens at a `function_call_start` line and closes at the
 * next `function_call_end` (inclusive). A trailing still-open group (streaming)
 * is returned as the last, incomplete segment. Lines before the first start are
 * dropped. Single-group blocks yield a single segment (back-compat).
 */
export const splitJSONFunctionSegments = (content: string): string[] => {
  const segments: string[] = [];
  let current: string[] | null = null;

  for (const { text, value } of readRecords(content)) {
    if (value?.type === 'function_call_start') {
      // Defensive: a new start without a preceding end closes the prior open group.
      if (current) segments.push(current.join('\n'));
      current = [text];
    } else if (current) {
      // Include every part (even unreadable or streaming fragments) in the open group.
      current.push(text);
      if (value?.type === 'function_call_end') {
        segments.push(current.join('\n'));
        current = null;
      }
    }
  }

  if (current) segments.push(current.join('\n'));

  return segments;
};

/** Describe a single function-call segment. */
export const analyzeJSONSegment = (
  segment: string,
): { functionName: string | null; callId: string | null; description: string | null; isComplete: boolean } => ({
  ...extractJSONFunctionInfo(segment),
  isComplete: readRecords(segment).some(r => r.value?.type === 'function_call_end'),
});

/**
 * Check if content contains JSON-style function calls
 * Returns detailed information about the JSON function call state
 */
export const containsJSONFunctionCalls = (block: HTMLElement): FunctionInfo => {
  let content = '';

  // Skip if this element is inside a function-block (avoid re-parsing rendered UI)
  if (block.closest('.function-block')) {
    return {
      hasFunctionCalls: false,
      isComplete: false,
      hasInvoke: false,
      hasParameters: false,
      hasClosingTags: false,
      languageTag: null,
      detectedBlockType: null,
      partialTagDetected: false,
    };
  }

  // Priority 1: Check if this element IS the hidden pre from codemirror-accessor
  // Hidden pre elements have id="cm-hidden-pre-*" or data-cm-source attribute
  const isHiddenPre = block.id?.startsWith('cm-hidden-pre-') || block.hasAttribute('data-cm-source');
  if (isHiddenPre && block.textContent) {
    content = block.textContent.trim();
    if (CONFIG.debug) {
      logger.debug('[JSON Parser] Using content from hidden pre element directly');
    }
  }

  // Priority 2: Check for hidden pre element linked to this block
  // This is for Monaco/CodeMirror editors
  if (!content) {
    const cmMonitoredId = block.getAttribute('data-cm-monitored');
    const blockId = block.getAttribute('data-block-id');
    const cmSourceId = block.getAttribute('data-cm-source');
    const sourceId = cmMonitoredId || blockId || cmSourceId;

    if (sourceId) {
      const hiddenPre =
        document.getElementById(`cm-hidden-pre-${sourceId}`) ||
        document.querySelector(`pre[data-cm-source="${sourceId}"]`);
      if (hiddenPre?.textContent) {
        content = hiddenPre.textContent.trim();
        if (CONFIG.debug) {
          logger.debug('[JSON Parser] Using clean content from hidden pre:', sourceId);
        }
      }
    }
  }

  // Priority 3: Check for code child (for syntax-highlighted blocks, avoiding .function-block children)
  if (!content) {
    const codeChild = block.querySelector('code:not(.function-block code)');
    if (codeChild?.textContent) {
      content = codeChild.textContent.trim();
    }
  }

  // Priority 4: the element's own text. readRecords skips labels around the JSON.
  if (!content) content = block.textContent?.trim() || '';

  const result: FunctionInfo = {
    hasFunctionCalls: false,
    isComplete: false,
    hasInvoke: false,
    hasParameters: false,
    hasClosingTags: false,
    languageTag: null,
    detectedBlockType: null,
    partialTagDetected: false,
  };

  // Always log for debugging
  if (CONFIG.debug) {
    logger.debug('[JSON Parser] Checking element:', block.tagName, block.className);
    logger.debug('[JSON Parser] Content length:', content.length);
    logger.debug('[JSON Parser] Content preview:', content.substring(0, 200));
  }

  // Enhanced quick check: must contain JSON-like patterns (lenient for streaming)
  // Handle both single and double quotes for type field
  const hasTypeField = /['"]?type['"]?\s*:/i.test(content) || content.includes('"type"') || content.includes("'type'");

  // Accept partial matches during streaming (e.g., "function_ca" while typing "function_call")
  // Enhanced to handle Unicode word boundaries
  const hasFunctionCall =
    content.includes('function_call') ||
    (hasTypeField && /function_call_\w*/u.test(content)) ||
    (hasTypeField && content.includes('function_ca')) || // Partial match
    (hasTypeField && /function_call_start/u.test(content));

  const hasParameter =
    content.includes('"parameter"') ||
    content.includes("'parameter'") ||
    (hasTypeField && /\bparameter\b/u.test(content));

  // Also check if it looks like start of JSON object with type field
  const looksLikeJSONStart =
    content.includes('{"type"') ||
    content.includes('{ "type"') ||
    content.includes("{'type'") ||
    content.includes("{ 'type'");

  if (CONFIG.debug) {
    logger.debug('[JSON Parser] Pattern check:', {
      hasTypeField,
      hasFunctionCall,
      hasParameter,
      looksLikeJSONStart,
      willProceed: hasTypeField && (hasFunctionCall || hasParameter || looksLikeJSONStart),
    });
  }

  // Accept if it looks like JSON function call structure (lenient for streaming)
  if (!(hasTypeField && (hasFunctionCall || hasParameter || looksLikeJSONStart))) {
    if (CONFIG.debug) {
      logger.debug('[JSON Parser] Quick check failed - not JSON function call');
    }
    return result;
  }

  if (CONFIG.debug) {
    logger.debug('[JSON Parser] Quick check passed - parsing JSON lines');
  }

  const state: JSONFunctionState = {
    hasFunctionStart: false,
    hasFunctionEnd: false,
    functionName: null,
    callId: null,
    description: null,
    parameterCount: 0,
    lines: [],
  };

  let hasPartialJSON = false;

  // Count starts vs ends so multi-group blocks report completion correctly.
  let startCount = 0;
  let endCount = 0;

  for (const { value } of readRecords(content)) {
    if (!value) {
      hasPartialJSON = true;
      continue;
    }
    const parsed = value as JSONFunctionLine;

    state.lines.push(parsed);

    switch (parsed.type) {
      case 'function_call_start':
        state.hasFunctionStart = true;
        state.functionName = parsed.name || null;
        state.callId = parsed.call_id?.toString() || null;
        startCount++;
        break;

      case 'description':
        state.description = parsed.text || null;
        break;

      case 'parameter':
        state.parameterCount++;
        break;

      case 'function_call_end':
        state.hasFunctionEnd = true;
        endCount++;
        break;
    }
  }

  // Determine if this is a JSON function call
  // Accept if we found a function start OR if we have partial JSON that looks like a function call
  if (state.hasFunctionStart || (hasPartialJSON && looksLikeJSONStart)) {
    result.hasFunctionCalls = true;
    result.detectedBlockType = 'json';
    result.hasInvoke = state.hasFunctionStart;
    result.hasParameters = state.parameterCount > 0;
    result.hasClosingTags = state.hasFunctionEnd;
    // Multi-group aware: complete only once every started group has been closed.
    result.isComplete = startCount > 0 && endCount >= startCount;
    result.invokeName = state.functionName || undefined;
    result.textContent = state.description || undefined;
    result.partialTagDetected = hasPartialJSON;
  }

  if (typeof window !== 'undefined' && (window as any).__DEBUG_JSON_PARSER) {
    logger.debug('[JSON Parser] Final result:', {
      hasFunctionCalls: result.hasFunctionCalls,
      detectedBlockType: result.detectedBlockType,
      isComplete: result.isComplete,
      functionName: state.functionName,
      paramCount: state.parameterCount,
      hasEnd: state.hasFunctionEnd,
    });
  }

  return result;
};

/**
 * Extract function name and call_id from JSON function calls (handles partial/streaming content)
 */
export const extractJSONFunctionInfo = (
  content: string,
): {
  functionName: string | null;
  callId: string | null;
  description: string | null;
} => {
  let functionName: string | null = null;
  let callId: string | null = null;
  let description: string | null = null;

  for (const { text, value } of readRecords(content)) {
    if (value?.type === 'function_call_start') {
      functionName = value.name || null;
      callId = value.call_id?.toString() || null;
    } else if (value?.type === 'description') {
      description = value.text || null;
    } else if (!value && text.includes('function_call_start')) {
      // Still arriving: show what is there.
      functionName = text.match(/"name"\s*:\s*"([^"]+)"/)?.[1] ?? functionName;
      callId = text.match(/"call_id"\s*:\s*(\d+|"[^"]+")/)?.[1].replace(/"/g, '') ?? callId;
    }
    if (functionName && callId && description) break;
  }

  return { functionName, callId, description };
};

/**
 * Extract parameters from JSON function calls
 */
export const extractJSONParameters = (content: string): Record<string, any> => {
  const parameters: Record<string, any> = {};

  if (!content || typeof content !== 'string') {
    if (CONFIG.debug) {
      logger.debug('[JSON Parser] extractJSONParameters: Invalid content');
    }
    return parameters;
  }

  const records = readRecords(content);
  for (const { value } of records) {
    if (value?.type === 'parameter' && value.key) parameters[value.key] = value.value ?? ''; // never undefined
  }

  // Second pass, for display while a long value arrives. A call with such a part never runs: see describeCallProblem.
  // This handles cases where parameter values are long and arrive in chunks
  // Pattern matches: {"type": "parameter", "key": "keyname", "value": "partial content...
  // Even if the closing quote and brace are missing (streaming incomplete JSON)
  // Note: No trailing quote required - matches partial values during streaming
  const parameterPattern = /"type"\s*:\s*"parameter"[^}]*"key"\s*:\s*"([^"]+)"[^}]*"value"\s*:\s*"((?:[^"\\]|\\.)*)/g;

  let match;
  const unread = records
    .filter(r => !r.value)
    .map(r => r.text)
    .join('\n');
  while ((match = parameterPattern.exec(unread)) !== null) {
    const key = match[1];
    const value = match[2];

    // Only use regex-extracted value if we don't already have this parameter
    // (prefer complete values from successfully parsed JSON lines)
    if (!parameters.hasOwnProperty(key)) {
      // Unescape the value (handle \n, \t, \", etc.)
      const unescapedValue = value
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\r/g, '\r')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');

      parameters[key] = unescapedValue;

      if (CONFIG.debug) {
        logger.debug(`Extracted partial parameter via regex: ${key} (${unescapedValue.length} chars)`);
      }
    }
  }

  if (CONFIG.debug && Object.keys(parameters).length > 0) {
    logger.debug('[JSON Parser] extractJSONParameters result:', Object.keys(parameters));
  }

  return parameters;
};
