type Entry = { path: string; file: File }
export async function directory(root: FileSystemEntry | null, signal: AbortSignal) {
  if (!root?.isDirectory) throw Error('浏览器无法读取拖入的文件夹，请选择文件夹或手动放入目录')
  const files: Entry[] = []
  let count = 0
  async function visit(dir: FileSystemDirectoryEntry, path: string) {
    const reader = dir.createReader()
    while (true) {
      signal.throwIfAborted()
      const entries = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
      if (!entries.length) return
      for (const entry of entries) {
        signal.throwIfAborted()
        if (++count > 256) throw Error('文件和目录项超过 256 项')
        const name = path + entry.name
        if (name.split('/').length > 32) throw Error('目录超过 32 层')
        if (entry.isDirectory) await visit(entry as FileSystemDirectoryEntry, name + '/')
        else if (entry.isFile)
          files.push({
            path: name,
            file: await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail)),
          })
        else throw Error('不支持链接')
      }
    }
  }
  await visit(root as FileSystemDirectoryEntry, '')
  return files
}
export function validateFiles(files: Entry[]) {
  const names = new Set<string>()
  let size = 0
  for (const { path, file } of files) {
    const parts = path.split('/')
    if (
      parts.some((x) => !x || x === '.' || x === '..' || x.includes('\\')) ||
      names.has(path.toLowerCase())
    )
      throw Error('非法或重复路径')
    if (parts.length > 32) throw Error('目录超过 32 层')
    names.add(path.toLowerCase())
    if (parts.length > 1 && file.name === 'aar-plugin.json') throw Error('一次请选择一个插件包')
    if (path === 'aar-plugin.json' && file.size > 131072) throw Error('清单超过 128 KiB')
    if ((size += file.size) > 16777216) throw Error('包超过 16 MiB')
  }
  if (!names.has('aar-plugin.json')) throw Error('请选择根目录含 aar-plugin.json 的完整文件夹')
  if (files.length > 256) throw Error('文件和目录项超过 256 项')
}

export function upload(files: Entry[]) {
  validateFiles(files)
  const data = new FormData()
  for (const { file, path } of files) data.append('files', file, path)
  return data
}
