const STORE = "backgrounds";
const KEY = "workspace";

// Resolve a write only after the transaction commits. A quota error can still
// abort the transaction after the request succeeds.
function accessImage(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest
) {
  return new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open("aify-appearance", 1);
    open.addEventListener("upgradeneeded", () =>
      open.result.createObjectStore(STORE)
    );
    open.addEventListener("error", () =>
      reject(
        new Error("Cannot open the background store", { cause: open.error })
      )
    );
    open.addEventListener("success", () => {
      const db = open.result;
      try {
        const transaction = db.transaction(STORE, mode);
        const request = run(transaction.objectStore(STORE));
        transaction.addEventListener("complete", () => resolve(request.result));
        transaction.addEventListener("abort", () =>
          reject(
            new Error("Cannot access the background image", {
              cause: transaction.error,
            })
          )
        );
      } catch (error) {
        reject(
          new Error("Cannot access the background image", { cause: error })
        );
      } finally {
        db.close();
      }
    });
  });
}

export async function loadBackgroundImage() {
  const image = await accessImage("readonly", (store) => store.get(KEY));
  return image instanceof Blob ? image : null;
}

export async function saveBackgroundImage(image: File | null) {
  if (image) {
    const bitmap = await createImageBitmap(image);
    bitmap.close();
  }
  await accessImage("readwrite", (store) =>
    image ? store.put(image, KEY) : store.delete(KEY)
  );
}
