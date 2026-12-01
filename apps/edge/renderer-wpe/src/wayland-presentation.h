#pragma once

#include <wpe/wpe-platform.h>

typedef struct TcWaylandPresentation TcWaylandPresentation;

/* Observe the WPE view's next real compositor presentation. Release the
 * observer before the view or display. All calls run on WPE's main loop. */
TcWaylandPresentation *tc_wayland_presentation_watch (WPEView *view);
void tc_wayland_presentation_free (TcWaylandPresentation *watch);

/* Check the registered compositor protocol without creating a view. Return
 * NULL on success or a fixed diagnostic code. */
const char *tc_wayland_presentation_check (WPEDisplay *display);
