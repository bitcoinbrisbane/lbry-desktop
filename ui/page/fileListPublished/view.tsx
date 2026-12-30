import * as PAGES from "constants/pages";
import * as ICONS from "constants/icons";
import React, { useEffect, useMemo } from "react";
import Button from "component/button";
import ClaimList from "component/claimList";
import ClaimPreview from "component/claimPreview";
import Page from "component/page";
import Paginate from "component/common/paginate";
import { PAGE_PARAM, PAGE_SIZE_PARAM } from "constants/claim";
import Spinner from "component/spinner";
import Yrbl from "component/yrbl";
import { FormField, Form } from "component/common/form";
import Icon from "component/common/icon";
import classnames from "classnames";

const FILTER_ALL = "stream,repost";
const FILTER_UPLOADS = "stream";
const FILTER_REPOSTS = "repost";
const PAGINATE_PARAM = "page";
const FILTER_DELAY_MS = 200;

// The claims to list: of the kinds chosen, and matching the search text in title, description, tags or file name.
export function filterClaims(claims: any[], searchText: string, filterBy: string) {
  const lowerCaseSearchText = searchText.toLowerCase();
  return claims.filter((claim) => {
    const value = claim.value || {};
    const src = value.source || {};
    const title = (value.title || "").toLowerCase();
    const description = (value.description || "").toLowerCase();
    const tags = (value.tags || []).join("").toLowerCase();
    const srcName = (src.name || "").toLowerCase();
    const textMatches =
      !searchText ||
      title.indexOf(lowerCaseSearchText) !== -1 ||
      description.indexOf(lowerCaseSearchText) !== -1 ||
      tags.indexOf(lowerCaseSearchText) !== -1 ||
      srcName.indexOf(lowerCaseSearchText) !== -1;
    return textMatches && filterBy.includes(claim.value_type);
  });
}

type Props = {
  checkPendingPublishes: () => void;
  clearPublish: () => void;
  fetching: boolean;
  history: {
    replace: (arg1: string) => void;
    push: (arg1: string) => void;
  };
  page: number;
  pageSize: number;
  myClaims: any;
  fetchAllMyClaims: () => void;
  location: {
    search: string;
  };
  initialSearchTerm: string;
};

function FileListPublished(props: Props) {
  const {
    checkPendingPublishes,
    clearPublish,
    fetching,
    page,
    pageSize,
    myClaims,
    fetchAllMyClaims,
    location,
    history,
    initialSearchTerm,
  } = props;

  const [filterBy, setFilterBy] = React.useState(FILTER_ALL);
  const [searchText, setSearchText] = React.useState(initialSearchTerm);
  // The search text the list is filtered by: what was typed, once typing has stopped for a moment.
  const [filterText, setFilterText] = React.useState(initialSearchTerm);
  const { search } = location;
  const params: Record<string, any> = {};

  params[PAGE_PARAM] = Number(page);
  params[PAGE_SIZE_PARAM] = Number(pageSize);

  const paramsString = JSON.stringify(params);

  useEffect(() => {
    const timeout = setTimeout(() => setFilterText(searchText), FILTER_DELAY_MS);
    return () => clearTimeout(timeout);
  }, [searchText]);

  // Worked out while rendering, not kept in state. It used to be set from an effect that ran after
  // every render and set a new array each time, so the page rendered without end (and, with the
  // effect below, was sent back to page 1 every time).
  const filteredClaims = useMemo(
    () => (fetching ? [] : filterClaims(myClaims, filterText, filterBy)),
    [fetching, myClaims, filterText, filterBy]
  );

  useEffect(() => {
    checkPendingPublishes();
  }, [checkPendingPublishes]);

  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get("searchText") === searchText || (!searchText && !params.has("searchText"))) return;
    params.set("searchText", searchText);
    history.replace("?" + params.toString());
  }, [searchText, history, search]);

  const urlTotal = filteredClaims.length;

  const urls = useMemo(() => {
    const params = JSON.parse(paramsString);
    const zeroIndexPage = Math.max(0, params.page - 1);
    const paginated = filteredClaims.slice(
      zeroIndexPage * params.page_size,
      zeroIndexPage * params.page_size + params.page_size
    );
    return paginated.map((claim) => claim.permanent_url);
  }, [filteredClaims, paramsString]);

  // Go back to the first page when the filter changes, so results are not hidden on a page
  // that was worked out for a different list. Not when the page first opens: the address may
  // name a page to show.
  const filterKey = `${filterBy}\n${filterText}`;
  const lastFilterKey = React.useRef(filterKey);
  useEffect(() => {
    if (lastFilterKey.current === filterKey) return;
    lastFilterKey.current = filterKey;
    const params = new URLSearchParams(search);
    if (params.get(PAGINATE_PARAM) === "1" || !params.has(PAGINATE_PARAM)) return;
    params.set(PAGINATE_PARAM, "1");
    history.replace("?" + params.toString());
  }, [filterKey, history, search]);

  useEffect(() => {
    fetchAllMyClaims();
  }, [fetchAllMyClaims]);

  return (
    // @ts-expect-error - TS2740 (ts-migration)
    <Page>
      <div className="card-stack">
        {!!urls && (
          <>
            <ClaimList
              // @ts-expect-error - TS2322 (ts-migration)
              noEmpty
              header={
                <span>
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    label={__("All")}
                    aria-label={__("All uploads")}
                    onClick={() => setFilterBy(FILTER_ALL)}
                    className={classnames(`button-toggle`, {
                      "button-toggle--active": filterBy === FILTER_ALL,
                    })}
                  />
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    label={__("Uploads")}
                    onClick={() => setFilterBy(FILTER_UPLOADS)}
                    className={classnames(`button-toggle`, {
                      "button-toggle--active": filterBy === FILTER_UPLOADS,
                    })}
                  />
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    label={__("Reposts")}
                    onClick={() => {
                      setFilterBy(FILTER_REPOSTS);
                      setSearchText("");
                    }}
                    className={classnames(`button-toggle`, {
                      "button-toggle--active": filterBy === FILTER_REPOSTS,
                    })}
                  />
                </span>
              }
              headerAltControls={
                <div className="card__actions--inline">
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    button="secondary"
                    label={__("Refresh")}
                    icon={ICONS.REFRESH}
                    disabled={fetching}
                    onClick={fetchAllMyClaims}
                  />
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    icon={ICONS.PUBLISH}
                    button="primary"
                    label={__("Upload")}
                    navigate={`/$/${PAGES.UPLOAD}`}
                    onClick={() => clearPublish()}
                  />
                  {/* @ts-expect-error - TS2769 - No overload matches this call. */}
                  <Form onSubmit={() => {}} className="wunderbar--inline">
                    <Icon icon={ICONS.SEARCH} />
                    <FormField
                      // @ts-expect-error - TS2322 - Type '{ className: string; value: string; onChange: (e: any) => void; type: string; placeholder: string; disabled: boolean; }' is not assignable to type 'IntrinsicAttributes & IntrinsicClassAttributes<FormField> & Pick<Readonly<Props> & Readonly<{ children?: ReactNode; }>, "error" | ... 22 more ... | "onChange"> & InexactPartial<...> & InexactPartial<...>'.
                      className="wunderbar__input--inline"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      type="text"
                      placeholder={__("Search Uploads")}
                      disabled={filterBy === FILTER_REPOSTS}
                    />
                  </Form>
                </div>
              }
              persistedStorageKey="claim-list-published"
              uris={fetching ? [] : urls}
              loading={fetching}
            />
            {fetching &&
              new Array(Number(pageSize)).fill(1).map((x, i) => <ClaimPreview key={i} placeholder="loading" />)}
            <Paginate totalPages={urlTotal > 0 ? Math.ceil(urlTotal / Number(pageSize)) : 1} />
          </>
        )}
      </div>
      {!fetching && myClaims.length === 0 && (
        <React.Fragment>
          {!fetching ? (
            <section className="main--empty">
              <Yrbl
                title={filterBy === FILTER_REPOSTS ? __("No Reposts") : __("No uploads")}
                subtitle={
                  filterBy === FILTER_REPOSTS
                    ? __("You haven't reposted anything yet. Do it.")
                    : __("You haven't uploaded anything yet. This is where you can find them when you do!")
                }
                actions={
                  filterBy !== FILTER_REPOSTS && (
                    <div className="section__actions">
                      <Button
                        // @ts-expect-error - TS2322 (ts-migration)
                        button="primary"
                        navigate={`/$/${PAGES.UPLOAD}`}
                        label={__("Upload Something New")}
                        onClick={() => clearPublish()}
                      />
                    </div>
                  )
                }
              />
            </section>
          ) : (
            <section className="main--empty">
              <Spinner delayed />
            </section>
          )}
        </React.Fragment>
      )}
    </Page>
  );
}

export default FileListPublished;
