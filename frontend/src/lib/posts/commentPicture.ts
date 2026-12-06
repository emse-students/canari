/** The picture of a comment being written: PREPARED (compressed, its size read) and not uploaded. */
export interface PreparedPicture {
  file: File;
  /** The prepared picture's dimensions, when they could be read (a GIF's are). */
  dims?: { width: number; height: number };
}
