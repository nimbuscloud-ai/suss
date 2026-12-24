import path from "node:path";

export default async function scanProcessor(job) {
  return {
    handler: path.basename(import.meta.filename),
    scanned: job.data.exhibitId,
    keys: Object.keys(job.data).sort(),
  };
}
