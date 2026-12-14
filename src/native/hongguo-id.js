// Read the original JSON token before a 19-digit ID is rounded by Number.
const idFields = new Set(['series_id', 'vid', 'keyword', 'related_album_id', 'related_novel_book_id']);
function preserveHongguoId(key, value, context) {
  return typeof value === 'number' && idFields.has(key) && /^\d{16,}$/.test(context?.source)
    ? context.source : value;
}
module.exports = { preserveHongguoId };
