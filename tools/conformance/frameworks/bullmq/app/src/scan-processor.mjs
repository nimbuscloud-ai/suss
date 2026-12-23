export default async function scanProcessor(job) {
  return { scanned: job.data.exhibitId, keys: Object.keys(job.data).sort() };
}
