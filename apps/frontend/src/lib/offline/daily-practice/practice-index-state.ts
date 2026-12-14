/**
 * practice_index 的「世代号」：任何会改写某个包内容的写入（整包投影重写、就地改写 pipeline）
 * 都会让该包的世代号递增。懒回填在读取内容之前记下世代号，写入之前再比对；
 * 不一致说明读到的是旧内容，必须丢弃重来，不能把旧索引写成新的。
 *
 * 单独成文件是为了让 learning-pack-read-model（写入方）和 practice-index（读取方）
 * 互不依赖，避免循环 import。
 */
const generations = new Map<string, number>()

export function practiceIndexGeneration(unitId: string) {
  return generations.get(unitId) ?? 0
}

export function bumpPracticeIndexGeneration(unitId: string) {
  generations.set(unitId, practiceIndexGeneration(unitId) + 1)
}
