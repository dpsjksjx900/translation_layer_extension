const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('translation-library', 3);
  request.onupgradeneeded = event => {
    request.result.createObjectStore('snapshot-status');
    if (event.oldVersion === 0) {
      request.result.createObjectStore('handles');
      request.result.createObjectStore('snapshots');
    } else if (request.result.objectStoreNames.contains('assets')) {
      request.result.deleteObjectStore('assets');
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function db(store, method, ...args) {
  const connection = await database;
  const reading = method === 'get' || method === 'getAll' || method === 'getAllKeys';
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(store, reading ? 'readonly' : 'readwrite');
    const request = transaction.objectStore(store)[method](...args);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}


export async function writeSnapshot(id, snapshot, status) {
  const connection = await database;
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(['snapshots', 'snapshot-status'], 'readwrite');
    if (snapshot) transaction.objectStore('snapshots').put(snapshot, id);
    else if (!status) transaction.objectStore('snapshots').delete(id);
    const statuses = transaction.objectStore('snapshot-status');
    if (status) statuses.put(status, id);
    else statuses.delete(id);
    transaction.oncomplete = () => resolve(undefined);
    transaction.onabort = () => reject(transaction.error);
  });
}
