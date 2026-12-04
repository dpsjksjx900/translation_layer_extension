interface Window {
  showDirectoryPicker(options?: {mode?: 'read' | 'readwrite'}): Promise<FileSystemDirectoryHandle>;
  showOpenFilePicker(options?: {types: {description: string; accept: Record<string, string[]>}[]; excludeAcceptAllOption?: boolean}): Promise<FileSystemFileHandle[]>;
}

interface FileSystemHandle {
  queryPermission(options?: {mode?: 'read' | 'readwrite'}): Promise<PermissionState>;
  requestPermission(options?: {mode?: 'read' | 'readwrite'}): Promise<PermissionState>;
}

interface FileSystemDirectoryHandle {
  entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
}

interface DataTransferItem {
  getAsFileSystemHandle(): Promise<FileSystemFileHandle | FileSystemDirectoryHandle | null>;
}

