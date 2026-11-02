/**
 * The decoder's last columns pick up the sync tone that follows them, which shows as a thin
 * coloured edge. The frame trims these columns off the display. The received data keeps them.
 */
export const EDGE_COLUMNS = 5
