// The rectangles include a border for texture filtering. The still lives
// share a camera but never cause each other's equipment sheets to load.
export const equipment = {
  club: {
    width: 2592, height: 1904,
    open: [0, 0, 2592, 460],
    sealed: [0, 464, 2592, 460],
    wild: [0, 928, 2592, 460],
    flight: [0, 1392, 734, 512],
    loft: [736, 1392, 734, 512],
  },
  forest: {
    width: 3456, height: 614,
    hero: [0, 0, 3456, 614],
  },
  grass: {
    width: 1680, height: 3316,
    racket: [0, 0, 1680, 2800],
    loft: [0, 2804, 734, 512],
  },
} as const
