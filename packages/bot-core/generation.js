import { profileDefaults, validProfiles } from './routes.js'
export const generationDefaults = Object.freeze({
  ...profileDefaults, shareDraft:false, allowedRooms:'',
  contextChars: 3200, maxTokens: 256, protocol: 'chat', stream: false, memory: true, fallbackModel: '', advancedModel: '', knowledge: '',
})

export function validGeneration(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !Object.hasOwn(generationDefaults, k))) return false
  const { allowedRooms, shareDraft, contextChars, maxTokens, protocol, stream, memory, fallbackModel, advancedModel, knowledge } = { ...generationDefaults, ...value }
  return typeof allowedRooms==='string' && allowedRooms.length<=512 && (!allowedRooms ||
    /^[a-zA-Z0-9_-]+(?:\s+[a-zA-Z0-9_-]+)*$/.test(allowedRooms)) &&
    typeof shareDraft === 'boolean' && validProfiles({ ...generationDefaults, ...value }) && Number.isInteger(contextChars) && contextChars >= 512 && contextChars <= 16000 &&
    Number.isInteger(maxTokens) && maxTokens >= 16 && maxTokens <= 8192 &&
    ['chat', 'completion', 'responses'].includes(protocol) &&
    typeof stream === 'boolean' && typeof memory === 'boolean' &&
    typeof knowledge === 'string' && knowledge.length <= 12000 &&
    typeof advancedModel === 'string' && advancedModel.length <= 128 && advancedModel.trim() === advancedModel &&
    typeof fallbackModel === 'string' && fallbackModel.length <= 128 && fallbackModel === fallbackModel.trim()
}

export function sameGeneration(a, b) {
  return Object.entries(generationDefaults).every(([key, fallback]) => (a?.[key] ?? fallback) === (b?.[key] ?? fallback))
}
