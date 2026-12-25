// Lights.app main program. A bash script as main program makes macOS see "/bin/bash", which it refuses without asking.
// This small program is seen as "Lights", so macOS can ask once for the music folder. The work is done in Resources/launch.sh.
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
extern char **environ;
int main(void) {
  char raw[PATH_MAX], me[PATH_MAX], sh[PATH_MAX + 32]; uint32_t n = sizeof raw;
  if (_NSGetExecutablePath(raw, &n) || !realpath(raw, me)) return 1;
  snprintf(sh, sizeof sh, "%s/../Resources/launch.sh", dirname(me));
  char *av[] = {"/bin/bash", sh, NULL}; pid_t p; int st = 0;
  if (posix_spawn(&p, av[0], NULL, NULL, av, environ)) return 1;
  waitpid(p, &st, 0);
  return WIFEXITED(st) ? WEXITSTATUS(st) : 1;
}
