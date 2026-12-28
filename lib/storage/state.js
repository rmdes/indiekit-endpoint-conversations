/**
 * Polling state storage
 * @module storage/state
 */

const filter = { _id: "poll_cursors" };

/**
 * Get polling state
 * @param {object} application - Indiekit application
 * @returns {Promise<object>} State
 */
export async function getState({ collections }) {
  return (await collections?.get("conversation_state")?.findOne(filter)) ?? {};
}

/**
 * Update polling state
 * @param {object} application - Indiekit application
 * @param {object} fields - Fields to set
 */
export async function setState({ collections }, fields) {
  const collection = collections.get("conversation_state");

  if (await collection.findOne(filter)) {
    await collection.updateOne(filter, { $set: fields });
  } else {
    await collection.insertOne({ ...filter, ...fields });
  }
}
