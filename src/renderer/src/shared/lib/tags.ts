/** Tags as the website keeps them: lower case, with single spaces. */
export const toTag = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase()

/** 2 to 24 letters, numbers, spaces and hyphens, starting with a letter or a number. */
export const isTag = (tag: string): boolean => /^[\p{L}\d][\p{L}\d -]{1,23}$/u.test(tag)
