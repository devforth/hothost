FROM ubuntu:26.04 AS psbuilder
RUN apt-get update -y && apt-get -y install build-essential gettext autoconf pkg-config \
  gcc make git autopoint libtool libtool-bin
RUN git clone https://gitlab.com/procps-ng/procps.git
WORKDIR /procps
RUN git checkout v3.3.17 && find . \( -type d -name .git -prune \) -o -type f -print0 | xargs -0 sed -i 's|"/proc|"/host/proc|g' &&\
find . \( -type d -name .git -prune \) -o -type f -print0 | xargs -0 sed -i 's|void look_up_our_self(proc_t \*p) {|void look_up_our_self(proc_t *p) {return 1; }; int a12(proc_t *p) { |g' &&\
./autogen.sh &&\
LDFLAGS=-static CFLAGS="-O2 -Wno-error=return-mismatch" ./configure --without-ncurses

RUN make ps/pscommand

FROM ubuntu:26.04
COPY --from=psbuilder /procps/ps/pscommand /pscommand

# pebble: the service manager the Ubuntu rock ships outside any package, so apt never updates it and its Go
# carries CVEs; the agent starts getinfo.sh itself and never runs it
RUN apt-get update -y && \
  apt-get upgrade -y && \
  apt-get install -y --no-install-recommends curl ca-certificates moreutils && \
  rm -rf /var/lib/apt/lists/* /usr/bin/pebble
ADD getinfo.sh .

# run getinfo.sh with nice 19
CMD ["nice", "-n", "15", "bash", "./getinfo.sh"]
