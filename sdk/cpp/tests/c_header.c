/* maywind.h is plain C: this file compiles and links as C, calling a few functions of each kind. */
#include <stdio.h>

#include "maywind.h"

int main(void) {
	double score = 980;
	char variant[64];
	maywind_progress("level-1", MAYWIND_COMPLETE, &score);
	maywind_design("shop:open", NULL);
	printf("%d %zu\n", maywind_init("", "1", NULL, NULL), maywind_variant("x", variant, sizeof variant));
	return 0;
}
