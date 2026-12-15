import React from "react";
import { useDispatch, useSelector } from "react-redux";
import { useHistory, useLocation } from "react-router-dom";
import * as ICONS from "constants/icons";
import Page from "component/page";
import ClaimPreviewTile from "component/claimPreviewTile";
import Icon from "component/common/icon";
import Paginate from "component/common/paginate";
import { doClearContentHistoryUri } from "redux/actions/content";
import { makeSelectHistoryForPage, selectHistoryPageCount } from "redux/selectors/content";

export default function NavigationHistoryPage() {
  const dispatch = useDispatch();
  const history = useHistory();
  const { search } = useLocation();
  const pageCount = useSelector(selectHistoryPageCount);
  const requestedPage = Number(new URLSearchParams(search).get("page"));
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const visiblePage = Math.min(page, Math.max(1, pageCount));
  const selectPage = React.useMemo(() => makeSelectHistoryForPage(visiblePage - 1), [visiblePage]);
  const historyItems: { uri: string }[] = useSelector(selectPage);
  React.useEffect(() => {
    if (page !== visiblePage) {
      const params = new URLSearchParams(search);
      params.set("page", String(visiblePage));
      history.replace("?" + params.toString());
    }
  }, [history, page, search, visiblePage]);

  return (
    // @ts-expect-error - TS2740 (ts-migration)
    <Page fullWidthPage>
      <div className="claim-grid__wrapper">
        <h1 className="claim-grid__header">
          <Icon className="claim-grid__header-icon" sectionIcon icon={ICONS.HISTORY} size={20} />
          <span className="claim-grid__title">{__("History")}</span>
        </h1>
        {historyItems.length > 0 ? (
          <ul className="claim-grid">
            {historyItems.map(({ uri }) => (
              <ClaimPreviewTile
                key={uri}
                uri={uri}
                onRemoveFromHistory={() => dispatch(doClearContentHistoryUri(uri))}
              />
            ))}
          </ul>
        ) : (
          <p>{__("Your history is empty")}</p>
        )}
        {pageCount > 1 && page === visiblePage && <Paginate totalPages={pageCount} />}
      </div>
    </Page>
  );
}
