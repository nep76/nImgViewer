/** 
 * @typedef {Object} WorkspaceStoreEntry
 * @property {string} id
 * @property {string} name
 * @property {boolean} [rebuildCache]
 * @property {Number} [scrollPos]
 * @property {boolean} [pending]
*/

/**
 * @typedef {Record<string, WorkspaceStoreEntry>} WorkspaceStore
 */

/**
 * @typedef {Object} ScrollAnchorRestore
 * @property {Object} image
 * @property {number} ratioTop
 */

/** 
 * @typedef {Object} ScrollAnchor
 * @property {Object} image
 * @property {Number} ratioTop
 * @property {Number} sampleX
 * @property {Number} initX
 * @property {boolean} avail
 * @property {ScrollAnchorRestore} restore
 */

export {};